const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_nexora_123";
const BOB_UID = "bob_nexora_456";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

// --- 1. Unauthenticated Access Denial ---

test("Unauthenticated user: denied across all collections", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const now = new Date(Date.now() - 1000);

  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice",
      email: "alice@example.com",
      preferredTone: "FUTURISTIC",
      accentTheme: "NEON_BLUE",
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("tasks").get()
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("chat_messages").get()
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("generations").get()
  );
});

// --- 2. UserProfile Rules & Partial Updates ---

test("UserProfile: owner create, partial update, and invalid/cross-user rejection", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 10000);

  // Create without optional fields
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice Vance",
      email: "alice@nexora.ai",
      preferredTone: "FUTURISTIC",
      accentTheme: "NEON_BLUE",
      createdAt: created,
      updatedAt: created,
    })
  );

  // Owner read succeeds
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).get());

  // Cross-user read/write fails
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).update({
      displayName: "Hacked",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Collection-wide list on /users is denied
  await assertFails(aliceDb.collection("users").get());

  // Valid partial update
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      displayName: "Alice V.",
      roleTitle: "AI Product Architect",
      bio: "Building next-gen AI workflows.",
      preferredTone: "CREATIVE",
      accentTheme: "CYBER_VIOLET",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject ghost field (Shadow Update test)
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject immutable createdAt mutation
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      createdAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

// --- 3. DailyTask Rules & Queries ---

test("DailyTask: owner CRUD, empty list, cross-user denial, and schema bounds", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 10000);

  // Empty subcollection list query succeeds (no existing() dependency on list)
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("tasks").get()
  );

  // Valid create payload (no @DocumentId `id` field, optional notes/dueLabel omitted)
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").set({
      userId: ALICE_UID,
      title: "Launch NEXORA AI beta",
      category: "BUSINESS",
      priority: "HIGH",
      completed: false,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Valid partial update (toggle completed)
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").update({
      completed: true,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject extra `id` field
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("tasks").doc("task_2").set({
      id: "task_2",
      userId: ALICE_UID,
      title: "Bad task",
      category: "PERSONAL",
      priority: "LOW",
      completed: false,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Reject future timestamp
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("tasks").doc("task_3").set({
      userId: ALICE_UID,
      title: "Future task",
      category: "PERSONAL",
      priority: "LOW",
      completed: false,
      createdAt: new Date(Date.now() + 60000),
      updatedAt: new Date(Date.now() + 60000),
    })
  );

  // Reject cross-user list/get/update/delete
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("tasks").get()
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").get()
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").delete()
  );

  // Owner delete succeeds
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("tasks").doc("task_1").delete()
  );
});

// --- 4. ChatMessage Rules ---

test("ChatMessage: owner create/list/delete and immutable message updates", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 5000);

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("chat_messages")
      .doc("msg_1")
      .set({
        userId: ALICE_UID,
        role: "user",
        text: "Give me a SaaS startup idea.",
        sessionId: "default",
        createdAt: created,
      })
  );

  // Query matching Kotlin orderBy("createdAt")
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("chat_messages")
      .orderBy("createdAt", "asc")
      .get()
  );

  // Updates are forbidden on chat messages
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("chat_messages")
      .doc("msg_1")
      .update({ text: "Altered history" })
  );

  // Cross-user read denied
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("chat_messages")
      .get()
  );

  // Owner delete succeeds
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("chat_messages")
      .doc("msg_1")
      .delete()
  );
});

// --- 5. AiGeneration Vault Rules ---

test("AiGeneration: owner create/pin/delete, bounded paletteHexes, and cross-user denial", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 5000);

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("generations")
      .doc("gen_1")
      .set({
        userId: ALICE_UID,
        toolType: "BRAND_ASSISTANT",
        title: "Aurora Labs Identity",
        promptSummary: "AI robotics brand",
        outputContent: "Brand concept details...",
        paletteHexes: ["#070B19", "#3B82F6", "#8B5CF6", "#06B6D4"],
        pinned: false,
        createdAt: created,
        updatedAt: created,
      })
  );

  // Pin toggle partial update succeeds
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("generations")
      .doc("gen_1")
      .update({
        pinned: true,
        updatedAt: new Date(Date.now() - 1000),
      })
  );

  // Reject mutating toolType
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("generations")
      .doc("gen_1")
      .update({
        toolType: "BUSINESS_IDEA",
        updatedAt: new Date(Date.now() - 1000),
      })
  );

  // Reject paletteHexes exceeding max size 6
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("generations")
      .doc("gen_2")
      .set({
        userId: ALICE_UID,
        toolType: "BRAND_ASSISTANT",
        title: "Too many colors",
        promptSummary: "Test",
        outputContent: "Content",
        paletteHexes: ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666", "#777777"],
        pinned: false,
        createdAt: created,
        updatedAt: created,
      })
  );

  // Cross-user read denied
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("generations")
      .get()
  );
});
