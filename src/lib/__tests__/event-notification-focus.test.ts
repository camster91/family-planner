// Authored UNRUN: mocked target admission, not PostgreSQL or rendered privacy proof.
jest.mock('../household-lock', () => ({lockUser:jest.fn(),lockHousehold:jest.fn()}));
import { readEventNotificationFocus } from '../event-notification-focus';
const owner = {userId:'parent-a',familyId:'family-a',role:'parent',tokenVersion:2};
const row = {id:'event-a',title:'Family picnic',start_time:new Date('2026-12-04T16:00:00.000Z'),end_time:new Date('2026-12-04T17:30:00.000Z')};
function fixture() {
  const tx = {$queryRaw:jest.fn().mockResolvedValueOnce([{family_id:owner.familyId,role:owner.role,token_version:2}])
    .mockResolvedValueOnce([{features:{}}]).mockResolvedValueOnce([{id:row.id}]),
    event:{findFirst:jest.fn(async () => row)}};
  return {tx,db:{$transaction:jest.fn(async (work:(tx:unknown) => unknown) => work(tx))}};
}

it('refuses child roles before entering the private transaction', async () => {
  const {db} = fixture();
  expect(await readEventNotificationFocus({...owner,role:'child'},row.id)).toBeNull();
  expect(db.$transaction).not.toHaveBeenCalled();
});
