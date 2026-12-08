import fs from "node:fs";
import path from "node:path";
import "@/lib/household-member-lifecycle";

const ROOT = path.resolve(__dirname, "../../..");

describe("member audit-subject expand contract", () => {
  it("keeps Activity and DeviceAuditEvent actors and adds same-household tombstoned subjects", () => {
    const schema = fs.readFileSync(
      path.join(ROOT, "prisma/schema.prisma"),
      "utf8",
    );
    for (const model of ["Activity", "DeviceAuditEvent"]) {
      const block =
        new RegExp(`model ${model} \\{([\\s\\S]*?)^\\}`, "m").exec(
          schema,
        )?.[1] ?? "";
      expect(block).toMatch(/subject_member_id\s+String\?/);
      expect(block).toMatch(/subject_member_erased\s+Boolean/);
      expect(block).toContain("references: [id, family_id]");
      expect(block).toContain("onDelete: NoAction");
      expect(block).toContain("onUpdate: NoAction");
      expect(block).toContain(
        `map: "${model === "Activity" ? "Activity" : "DeviceAuditEvent"}_subject_member_fkey"`,
      );
    }
    expect(schema).toMatch(/user\s+User\s+@relation\("UserActivities"/);
    expect(schema).toMatch(/actor\s+User\?\s+@relation\("DeviceAuditActor"/);
    expect(schema).toMatch(
      /device\s+HouseholdDevice\?\s+@relation\([^\n]+onDelete: SetNull\)/,
    );
    expect(schema).toContain(
      'activities Activity[] @relation("ActivitySubjectMember")',
    );
    expect(schema).toContain(
      'device_audit_events DeviceAuditEvent[] @relation("DeviceAuditSubjectMember")',
    );
  });
});
