const { execFile } = require("child_process");
let currentTTSProcess = null;

// Static script: the (untrusted) text is never embedded in the command line.
// It is passed through an environment variable and read as data only.
const PS_SCRIPT =
  "Add-Type -AssemblyName System.Speech; " +
  "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
  "$s.Rate = 3; " +
  "$s.Speak($env:OPENGUIDER_TTS_TEXT)";

function speakText(text) {
  return new Promise((resolve) => {
    stopSpeaking();
    currentTTSProcess = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PS_SCRIPT],
      {
        windowsHide: true,
        env: { ...process.env, OPENGUIDER_TTS_TEXT: String(text ?? "") },
      },
      () => { currentTTSProcess = null; resolve(); }
    );
  });
}

function stopSpeaking() {
  if (currentTTSProcess) {
    currentTTSProcess.kill("SIGTERM");
    currentTTSProcess = null;
  }
}

module.exports = { speakText, stopSpeaking };
