import { constantTimeSecretEqual } from "../src/scheduler-secret.js";

describe("constantTimeSecretEqual", () => {
  const expected = "0123456789abcdef".repeat(4);

  it("accepts an exact secret", () => {
    expect(constantTimeSecretEqual(expected, expected)).toBe(true);
  });

  it.each([
    ["", "empty"],
    [expected.slice(1), "shorter"],
    [`${expected}0`, "longer"],
    [`${expected.slice(0, -1)}e`, "different"]
  ])("rejects a %s secret", (received) => {
    expect(constantTimeSecretEqual(received, expected)).toBe(false);
  });
});
