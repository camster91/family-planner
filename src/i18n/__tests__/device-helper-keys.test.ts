import {
  deviceHelperEnglish,
  deviceHelperMessages,
  deviceHelperSpanish,
} from "../device-helper";

it("keeps the shared-tablet helper dictionaries aligned and nonempty", () => {
  expect(Object.keys(deviceHelperSpanish).sort()).toEqual(
    Object.keys(deviceHelperEnglish).sort(),
  );
  for (const key of Object.keys(deviceHelperEnglish) as Array<
    keyof typeof deviceHelperEnglish
  >) {
    expect(deviceHelperSpanish[key].trim()).not.toBe("");
  }
  expect(deviceHelperMessages.en).toBe(deviceHelperEnglish);
  expect(deviceHelperMessages.es).toBe(deviceHelperSpanish);
});
