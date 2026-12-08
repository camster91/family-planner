import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

// Real workerd/D1 + the application's actual read factory, without provider
// credentials, production routes, account cookies or persistent household data.
const only=process.argv.find(value=>value.startsWith('--only='))?.slice('--only='.length).split(',')
const allowedOnly=["list-tasks", "event-reminders", "event-series", "event-all-day", "icloud-sync", "event-participants", "calendar-sync", "calendar-subscriptions", "notification-inbox", "notification-preferences", "calendar-events", "schedule-review", "event-mutations", "assistant-delete-target", "chore-reads", "chore-delete", "account-deletion", "analytics-feedback", "device-parent", "budget", "food-planning", "wishlist", "ai-usage", "food-source-versions", "assistant-actions", "food-source", "notes-projects", "board-settings", "board", "storage", "messages", "account-recovery", "inventory-recovery", "allowance", "device-writes", "routines", "meals", "inventory", "recipe-grocery", "recipe-library", "read-witness-numeric", "health", "rewards", "activity-locations-pickups", "anniversaries", "search", "review-inbox", "handoffs", "finance-archive-export", "weekly-reset", "responsibility", "morning-summary", "r2-storage", "inventory-cooking-review", "food-ai-feedback", "calendar-import", "family-import"]
if(only&&(!only.length||only.some(name=>!allowedOnly.includes(name))))throw new Error('Unknown native smoke slice')
// Slice routes requested so far, so the full run never seeds a slice twice.
const requested=new Set()
const nativeFetch=globalThis.fetch
globalThis.fetch=(input,init)=>{
  const slice=/^http:\/\/127\.0\.0\.1:\d+\/([a-z0-9-]+)$/.exec(String(input))?.[1]
  if(slice)requested.add(slice)
  return nativeFetch(input,init)
}
const root = fileURLToPath(new URL('../../', import.meta.url))
const scratch = await mkdtemp(path.join(tmpdir(), 'herewoven-read-smoke-'))
const configPath = path.join(root, `.wrangler-read-smoke-${process.pid}.json`)
const state = path.join(scratch, 'state')
const wrangler = path.join(root, 'node_modules/wrangler/bin/wrangler.js')
// Disposable fixtures never edit their config while running. Disabling
// Wrangler's config watcher avoids a macOS chokidar readiness deadlock when
// several isolated probes run in parallel.
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_CI_DISABLE_CONFIG_WATCHING: 'true' }
const logPath = path.join(scratch, 'worker.log')
let worker
const run = args => execFileSync(process.execPath, [wrangler, ...args], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
try {
  await writeFile(configPath, JSON.stringify({
    name: 'herewoven-local-read-smoke', main: path.join(root, 'scripts/cloudflare/fixtures/read-worker.ts'),
    tsconfig: 'tsconfig.json', compatibility_date: '2026-10-13', compatibility_flags: ['nodejs_compat'],
    // Bundle React (pulled in by lucide icons in src/lib/features.ts) as the
    // production Worker does; its development build needs console.createTask,
    // which workerd does not implement.
    define: { 'process.env.NODE_ENV': '"production"' },
    workers_dev: false, preview_urls: false,
    r2_buckets: [{ binding: 'UPLOADS', bucket_name: 'herewoven-local-private-uploads' }],
    durable_objects: { bindings: [{ name: 'PASSWORD_COMPUTE_DO', class_name: 'LocalPasswordCompute' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['LocalPasswordCompute'] }],
    d1_databases: [{ binding: 'DB', database_name: 'local-read-smoke', database_id: '00000000-0000-0000-0000-000000000001', migrations_dir: path.join(root, 'database/cloudflare') }],
  }))
  const databaseArgs = ['DB', '--local', '--config', configPath, '--persist-to', state]
  run(['d1', 'migrations', 'apply', ...databaseArgs])
  const fixture = path.join(scratch, 'fixture.sql')
  await writeFile(fixture, `INSERT INTO Family (id,name,invite_code,ambient_photo_ids) VALUES ('read-family-a','Fabricated A','local-a','["fixture-photo"]'),('read-family-b','Fabricated B','local-b','[]');
INSERT INTO User (id,email,name,family_id,email_verified,created_at) VALUES
('read-a','a@example.test','Fabricated A','read-family-a',1,1760000000000),
('read-b','b@example.test','Fabricated B','read-family-a',0,1760000000000),
('read-c','c@example.test','Fabricated C','read-family-b',1,1760000000000);`)
  run(['d1', 'execute', ...databaseArgs, '--file', fixture])
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  const log = createWriteStream(logPath)
  worker = spawn(process.execPath, [wrangler, 'dev', '--local', '--config', configPath, '--persist-to', state, '--port', String(port)], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  worker.stdout.pipe(log); worker.stderr.pipe(log)
  const url = `http://127.0.0.1:${port}/probe`
  let response
  for (let attempt = 0; attempt < 120; attempt++) {
    if (worker.exitCode !== null || worker.signalCode !== null) throw new Error('Local Worker exited before ready')
    try { response = await fetch(url, { signal: AbortSignal.timeout(2000) }); break } catch { await new Promise(resolve => setTimeout(resolve, 250)) }
  }
  assert.ok(response, 'Local Worker did not become ready')
  const first = await response.json()
  assert.equal(response.status, 200, JSON.stringify(first))
  assert.equal(first.refused.length, 11)
  if(only){
    const results={}
    const failures=[]
    for(const name of only){
      const response=await fetch(`http://127.0.0.1:${port}/${name}`,{signal:AbortSignal.timeout(120000)})
      const result=await response.json()
      if(response.status!==200) failures.push({slice:name,status:response.status,result})
      else results[name]=result
    }
    console.log(JSON.stringify(results))
    assert.equal(failures.length,0,JSON.stringify(failures))
  }else{
  // Fresh clients/primary sessions must work on concurrent Worker requests.
  await Promise.all(Array.from({ length: 12 }, async () => {
    const result = await fetch(url)
    assert.equal(result.status, 200, await result.text())
  }))
  const preferences = await fetch(`http://127.0.0.1:${port}/preferences`)
  const preferenceResult = await preferences.json()
  assert.equal(preferences.status, 200, JSON.stringify(preferenceResult))
  const settings = await fetch(`http://127.0.0.1:${port}/family-settings`)
  const settingsResult = await settings.json()
  assert.equal(settings.status, 200, JSON.stringify(settingsResult))
  const profiles = await fetch(`http://127.0.0.1:${port}/profiles`)
  const profileResult = await profiles.json()
  assert.equal(profiles.status, 200, JSON.stringify(profileResult))
  const familyPreferences = await fetch(`http://127.0.0.1:${port}/family-preferences`)
  const familyPreferenceResult = await familyPreferences.json()
  assert.equal(familyPreferences.status, 200, JSON.stringify(familyPreferenceResult))
  const notificationPreferences = await fetch(`http://127.0.0.1:${port}/notification-preferences`)
  const notificationPreferenceResult = await notificationPreferences.json()
  assert.equal(notificationPreferences.status, 200, JSON.stringify(notificationPreferenceResult))
  const calendars = await fetch(`http://127.0.0.1:${port}/calendar-subscriptions`)
  const calendarResult = await calendars.json()
  assert.equal(calendars.status, 200, JSON.stringify(calendarResult))
  const sync = await fetch(`http://127.0.0.1:${port}/calendar-sync`)
  const syncResult = await sync.json()
  assert.equal(sync.status, 200, JSON.stringify(syncResult))
  const events = await fetch(`http://127.0.0.1:${port}/calendar-events`)
  const eventResult = await events.json()
  assert.equal(events.status, 200, JSON.stringify(eventResult))
  const update = await fetch(`http://127.0.0.1:${port}/event-update`)
  const updateResult = await update.json()
  assert.equal(update.status, 200, JSON.stringify(updateResult))
  const mutations = await fetch(`http://127.0.0.1:${port}/event-mutations`)
  const mutationResult = await mutations.json()
  assert.equal(mutations.status, 200, JSON.stringify(mutationResult))
  const assistant = await fetch(`http://127.0.0.1:${port}/assistant-context`)
  const assistantResult = await assistant.json()
  assert.equal(assistant.status, 200, JSON.stringify(assistantResult))
  const source = await fetch(`http://127.0.0.1:${port}/assistant-source`)
  const sourceResult = await source.json()
  assert.equal(source.status, 200, JSON.stringify(sourceResult))
  const target = await fetch(`http://127.0.0.1:${port}/assistant-delete-target`)
  const targetResult = await target.json()
  assert.equal(target.status, 200, JSON.stringify(targetResult))
  const recurrence = await fetch(`http://127.0.0.1:${port}/recurring-chores`)
  const recurrenceResult = await recurrence.json()
  assert.equal(recurrence.status, 200, JSON.stringify(recurrenceResult))
  const choreReads = await fetch(`http://127.0.0.1:${port}/chore-reads`)
  const choreReadResult = await choreReads.json()
  assert.equal(choreReads.status, 200, JSON.stringify(choreReadResult))
  const inbox = await fetch(`http://127.0.0.1:${port}/notification-inbox`)
  const inboxResult = await inbox.json()
  assert.equal(inbox.status, 200, JSON.stringify(inboxResult))
  const choreState = await fetch(`http://127.0.0.1:${port}/chore-state`)
  const choreStateResult = await choreState.json()
  assert.equal(choreState.status, 200, JSON.stringify(choreStateResult))
  const check = await fetch(`http://127.0.0.1:${port}/chore-check`)
  const checkResult = await check.json()
  assert.equal(check.status, 200, JSON.stringify(checkResult))
  const choreDelete = await fetch(`http://127.0.0.1:${port}/chore-delete`)
  const choreDeleteResult = await choreDelete.json()
  assert.equal(choreDelete.status, 200, JSON.stringify(choreDeleteResult))
  const deviceParent = await fetch(`http://127.0.0.1:${port}/device-parent`)
  const deviceParentResult = await deviceParent.json()
  assert.equal(deviceParent.status, 200, JSON.stringify(deviceParentResult))
  const devicePairing = await fetch(`http://127.0.0.1:${port}/device-pairing`)
  const devicePairingResult = await devicePairing.json()
  assert.equal(devicePairing.status, 200, JSON.stringify(devicePairingResult))
  const deviceSessions = await fetch(`http://127.0.0.1:${port}/device-sessions`)
  const deviceSessionResult = await deviceSessions.json()
  assert.equal(deviceSessions.status, 200, JSON.stringify(deviceSessionResult))
  const choreUpdate = await fetch(`http://127.0.0.1:${port}/chore-update`)
  const choreUpdateResult = await choreUpdate.json()
  assert.equal(choreUpdate.status, 200, JSON.stringify(choreUpdateResult))
  const choreCreate = await fetch(`http://127.0.0.1:${port}/chore-create`)
  const choreCreateResult = await choreCreate.json()
  assert.equal(choreCreate.status, 200, JSON.stringify(choreCreateResult))
  const additions={}
  // Each slice seeds its own fixture rows once. The explicit calls above already
  // ran some slices, so a second call would hit their unique keys; run the rest.
  for(const name of allowedOnly.filter(name=>name!=='device-parent'&&!requested.has(name))){const response=await fetch(`http://127.0.0.1:${port}/${name}`,{signal:AbortSignal.timeout(120000)});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));additions[name]=result}
  console.log(JSON.stringify({ ...additions, deviceParent: deviceParentResult, devicePairing: devicePairingResult, deviceSessions: deviceSessionResult, choreUpdate: choreUpdateResult, choreCreate: choreCreateResult, choreDelete: choreDeleteResult, choreCheck: checkResult, notificationInbox: inboxResult, choreState: choreStateResult, choreReads: choreReadResult, recurringChores: recurrenceResult, assistantDeleteTarget: targetResult, assistantSource: sourceResult, assistantContext: assistantResult, eventMutations: mutationResult, eventUpdate: updateResult, calendarEvents: eventResult, calendarSync: syncResult, calendarSubscriptions: calendarResult, ...first, concurrentRequests: 12, preferences: preferenceResult, settings: settingsResult, profiles: profileResult, familyPreferences: familyPreferenceResult, notificationPreferences: notificationPreferenceResult }))
  }
} catch (error) {
  let output = ''
  try { output = await readFile(logPath, 'utf8') } catch { /* startup may fail before the log exists */ }
  console.error(output.slice(-6000))
  throw error
} finally {
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    const stopped = new Promise(resolve => worker.once('exit', resolve))
    worker.kill('SIGTERM')
    await stopped
  }
  await rm(configPath, { force: true })
  await rm(scratch, { recursive: true, force: true })
}
