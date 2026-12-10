import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, transaction } from "../src/db.js";

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  db.exec("CREATE TABLE probe (id INTEGER PRIMARY KEY, note TEXT)");
  return db;
}

const insert = (db, note) => db.prepare("INSERT INTO probe(note) VALUES(?)").run(note);
const notes = (db) => db.prepare("SELECT note FROM probe ORDER BY id").all().map((row) => row.note);

test("a nested transaction commits with its outer transaction", () => {
  const db = liveDb();
  try {
    transaction(db, () => {
      insert(db, "outer");
      transaction(db, () => insert(db, "inner"));
    });
    assert.deepEqual(notes(db), ["outer", "inner"]);
  } finally {
    db.close();
  }
});

test("an inner rollback keeps the outer work and the outer can still commit", () => {
  const db = liveDb();
  try {
    transaction(db, () => {
      insert(db, "outer");
      assert.throws(() => transaction(db, () => {
        insert(db, "inner");
        throw new Error("inner failed");
      }), /inner failed/);
      insert(db, "after");
    });
    assert.deepEqual(notes(db), ["outer", "after"]);
  } finally {
    db.close();
  }
});

test("an outer rollback discards committed inner work", () => {
  const db = liveDb();
  try {
    assert.throws(() => transaction(db, () => {
      transaction(db, () => insert(db, "inner"));
      throw new Error("outer failed");
    }), /outer failed/);
    assert.deepEqual(notes(db), []);
  } finally {
    db.close();
  }
});

test("two databases keep their nesting depth apart", () => {
  const a = liveDb();
  const b = liveDb();
  try {
    transaction(a, () => {
      insert(a, "a");
      transaction(b, () => insert(b, "b"));
    });
    assert.deepEqual(notes(a), ["a"]);
    assert.deepEqual(notes(b), ["b"]);
  } finally {
    a.close();
    b.close();
  }
});
