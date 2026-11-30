if (process.platform !== "android" || process.arch !== "arm64")
  throw new Error("Run this acceptance probe inside ARM64 Termux.");
const module = await import("@mmmbuto/node-pty-android-arm64"),
  pty = module.default || module;
const term = pty.spawn("bash", ["--noprofile", "--norc"], {
  name: "xterm-256color",
  cols: 80,
  rows: 24,
  cwd: process.cwd(),
  env: { ...process.env, PS1: "PANEL_TEST> " },
});
let output = "";
term.onData((data) => {
  output = (output + data).slice(-32000);
});
async function expect(pattern) {
  const deadline = Date.now() + 15000;
  while (!pattern.test(output)) {
    if (Date.now() > deadline)
      throw new Error("PTY acceptance probe failed: " + pattern);
    await new Promise((r) => setTimeout(r, 50));
  }
  output = "";
}
try {
  await expect(/PANEL_TEST>/);
  term.resize(91, 37);
  term.write("stty size\r");
  await expect(/37 91/);
  term.write("node\r");
  await new Promise((r) => setTimeout(r, 1000));
  output = "";
  term.write("console.log('NODE'+(20+22))\r");
  await expect(/NODE42/);
  term.write("\u0004");
  await expect(/PANEL_TEST>/);
  term.write("python\r");
  await expect(/>>>/);
  term.write("print('PY'+str(40+2))\r");
  await expect(/PY42/);
  term.write("\u0004");
  await expect(/PANEL_TEST>/);
  term.write("sleep 30\r");
  await new Promise((r) => setTimeout(r, 200));
  term.write("\u0003");
  await expect(/PANEL_TEST>/);
  term.write("printf '\\033[32mCOLOR\\033[0m\\n'\r");
  await expect(/\u001b\[32mCOLOR/);
  console.log(
    "PASS: real PTY, resize, Node REPL, Python REPL, Ctrl+C, Ctrl+D and ANSI colors.",
  );
  console.log(
    "Remaining manual checks: browser/PC LAN access, vim/nano/top, Android background survival, ngrok and Telegram.",
  );
} finally {
  term.kill();
}
