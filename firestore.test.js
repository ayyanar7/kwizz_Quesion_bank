const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_uid_001";
const BOB_UID = "bob_uid_002";
const SAMPLE_MOBILE_HASH = "a".repeat(64);
const SAMPLE_MPIN_HASH = "b".repeat(64);

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function validUserPayload(uid, overrides = {}) {
  const past = new Date(Date.now() - 5000);
  return {
    userId: uid,
    name: "Ananya Kumar",
    dob: "2001-05-14",
    mobile: "9876543210",
    mobileHash: SAMPLE_MOBILE_HASH,
    email: "ananya@example.com",
    mpinHash: SAMPLE_MPIN_HASH,
    preferredLanguage: "en",
    themeMode: "system",
    audioEnabled: true,
    subscriptionTier: "free",
    createdAt: past,
    updatedAt: past,
    ...overrides,
  };
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules, host: emulatorHost, port: emulatorPort },
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  if (testEnv) await testEnv.clearFirestore();
});

test("Unauthenticated user cannot read or write any collection", async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauth.collection("users").doc(ALICE_UID).get());
  await assertFails(unauth.collection("mobileHashes").doc(SAMPLE_MOBILE_HASH).get());
  await assertFails(unauth.collection("users").doc(ALICE_UID).set(validUserPayload(ALICE_UID)));
});

test("User profile create, partial update, immutability, and cross-user isolation", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).set(validUserPayload(ALICE_UID)));
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).get());

  // Cross-user read & update rejected
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).update({ name: "Spoof" }));

  // Valid partial update
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      preferredLanguage: "ta",
      subscriptionTier: "pro",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Ghost field & invalid enum rejected
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      preferredLanguage: "fr",
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Immutable createdAt mutation rejected
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      createdAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("Mobile hash lookup allows point get for duplicate check but blocks listing", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const past = new Date(Date.now() - 2000);

  await assertSucceeds(
    aliceDb.collection("mobileHashes").doc(SAMPLE_MOBILE_HASH).set({
      userId: ALICE_UID,
      createdAt: past,
    })
  );
  await assertSucceeds(bobDb.collection("mobileHashes").doc(SAMPLE_MOBILE_HASH).get());
  await assertFails(bobDb.collection("mobileHashes").get());
  await assertFails(bobDb.collection("mobileHashes").doc(SAMPLE_MOBILE_HASH).delete());
});

test("User subcollections (attempts, remarks, starred) allow owner queries and deny cross-user access", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const past = new Date(Date.now() - 3000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("attempts").doc("att_1").set({
      userId: ALICE_UID,
      title: "Mock Test 1",
      topicId: "ALL",
      difficulty: "all",
      dbTier: "free",
      totalQuestions: 12,
      attemptedCount: 10,
      correctCount: 8,
      wrongCount: 2,
      markedCount: 1,
      durationSeconds: 320,
      createdAt: past,
    })
  );
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("attempts").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("attempts").get());

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("remarks").doc("rem_1").set({
      userId: ALICE_UID,
      title: "Polity Articles",
      note: "Revise Articles 32 and 280.",
      topicId: "TOP_POLITY",
      createdAt: past,
      updatedAt: past,
    })
  );
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("remarks").doc("rem_1").update({
      note: "Revise Articles 32, 108, and 280.",
      updatedAt: new Date(Date.now() - 500),
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("starred").doc("FQ101").set({
      userId: ALICE_UID,
      questionId: "FQ101",
      dbTier: "free",
      topicId: "TOP_POLITY",
      createdAt: past,
    })
  );
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("starred").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("starred").get());
});
