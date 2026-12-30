const test = require("node:test");
const assert = require("node:assert/strict");

const { schema } = require("../../src/store");

test("store schema defaults aware assistance to disabled", () => {
  assert.ok(schema.awareAssistanceEnabled);
  assert.equal(schema.awareAssistanceEnabled.type, "boolean");
  assert.equal(schema.awareAssistanceEnabled.default, false);
});

test("store schema defaults ElevenLabs voice ID to non-retiring Infinity voice", () => {
  assert.ok(schema.elevenlabsVoiceId);
  assert.equal(schema.elevenlabsVoiceId.type, "string");
  assert.equal(schema.elevenlabsVoiceId.default, "OZ0L6eISlOejga3XjDFt");
});
