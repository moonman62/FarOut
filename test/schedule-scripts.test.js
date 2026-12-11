import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
const shell = process.platform === "win32"
  ? spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" })
  : { status: 1 };

const hasShell = shell.status === 0;
const skip = hasShell ? false : "Windows PowerShell is not available";
const run = (name, args) => spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script(name), ...args], {
  cwd: root, encoding: "utf8"
});

const plan = () => {
  const out = run("nightly-ingest.ps1", ["-Plan"]);
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
};

test("the nightly plan always names 23:30 New York and the rotating log", { skip }, () => {
  const decided = plan();
  assert.equal(decided.ok, true);
  assert.match(decided.et_now, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  assert.match(decided.log, /data[\\/]logs[\\/]ingest\.log$/);
  assert.match(decided.command, /src[\\/]ingest\.js/);
  assert.match(decided.command, /--log-file/);
  assert.match(decided.command, /--quiet/);

  if (decided.weekend || decided.run_at_et === decided.et_now) {
    assert.equal(decided.wait_seconds, 0, "a weekend or late night runs immediately");
  } else {
    assert.match(decided.run_at_et, /T23:30:00$/);
    assert.ok(decided.wait_seconds > 0);
  }
});

test("-Now skips the wait so an operator can test the wrapper today", { skip }, () => {
  const decided = JSON.parse(run("nightly-ingest.ps1", ["-Plan", "-Now"]).stdout);
  assert.equal(decided.wait_seconds, 0);
  assert.equal(decided.waiting, false);
});

test("the registration script describes a windowless task at 04:30 local", { skip }, () => {
  const out = run("schedule-task.ps1", ["-Show"]);
  assert.equal(out.status, 0, out.stderr);
  const task = JSON.parse(out.stdout);
  assert.equal(task.task_name, "FarOut nightly ingest");
  assert.equal(task.windowless, true);
  assert.match(task.action, /powershell(\.exe)?.*-WindowStyle Hidden.*nightly-ingest\.ps1/);
  assert.equal(task.hidden, true);
  assert.equal(task.start_when_available, true);
  assert.equal(task.multiple_instances, "IgnoreNew");
  assert.equal(task.trigger.daily_at, "04:30");
  assert.match(task.trigger.note, /04:30 local, 23:30 New York/);
  assert.match(task.log, /data[\\/]logs[\\/]ingest\.log$/);
  assert.equal(task.interactive_token, true);
});

test("the registration script has an unregister path and a task path", { skip }, () => {
  const out = run("schedule-task.ps1", ["-Show"]);
  assert.doesNotMatch(out.stdout, /Exception|error/i);
  const task = JSON.parse(out.stdout);
  assert.match(task.unregister, /Unregister-ScheduledTask/);
  assert.equal(task.task_path, "\\FarOut\\");
  assert.match(task.contact_file, /data[\\/]contact\.txt$/);
});


