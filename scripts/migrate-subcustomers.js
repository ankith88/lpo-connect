import { initializeApp } from 'firebase/app';
import { initializeFirestore, doc, getDoc, updateDoc, terminate } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: "AIzaSyDklo95QYbj4PGZeKAqRBBzCfFKc9CFoXs",
  authDomain: "mp-lpo-connect.firebaseapp.com",
  projectId: "mp-lpo-connect",
  storageBucket: "mp-lpo-connect.firebasestorage.app",
  messagingSenderId: "672243562252",
  appId: "1:672243562252:web:fa94020bf1184b4d817b29"
};

const app = initializeApp(firebaseConfig);
const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
}, "lpoconnect");

const subcustomersToMigrate = [
  { lpoId: "1834684", customerId: "2075283", targetName: "Liana" },
  { lpoId: "1834684", customerId: "2075291", targetName: "Sensory Assist" },
  { lpoId: "2072496", customerId: "2072506", targetName: "Demo 20261106 Sub Customer" }
];

const requestsToMigrate = [
  { requestId: "Ia1M5SqbMmk29GzX9ufH", targetName: "Liana" },
  { requestId: "vkojw9DoiTfdyUQV5JNu", targetName: "Liana" },
  { requestId: "N73OXtePZtx0kO1e24fL", targetName: "Sensory Assist" },
  { requestId: "SjMIH8vao16sy85xkQZ1", targetName: "Demo 20261106 Sub Customer" }
];

async function migrate() {
  console.log("=== STARTING MIGRATION IN lpoconnect ===");

  for (const item of subcustomersToMigrate) {
    const custRef = doc(db, `lpo/${item.lpoId}/customers`, item.customerId);
    const snap = await getDoc(custRef);
    if (!snap.exists()) {
      console.warn(`Customer doc not found: lpo/${item.lpoId}/customers/${item.customerId}`);
      continue;
    }
    const data = snap.data();
    const oldCompanyName = data.companyName || data.company_name;
    console.log(`Migrating Customer ${item.customerId}: "${oldCompanyName}" -> "${item.targetName}"`);

    await updateDoc(custRef, {
      companyName: item.targetName,
      company_name: item.targetName
    });
    console.log(`✅ Updated Customer ${item.customerId}`);
  }

  for (const reqItem of requestsToMigrate) {
    const reqRef = doc(db, "requests", reqItem.requestId);
    const snap = await getDoc(reqRef);
    if (!snap.exists()) {
      console.warn(`Request doc not found: requests/${reqItem.requestId}`);
      continue;
    }
    const data = snap.data();
    const oldCompany = data.customer?.company;
    console.log(`Migrating Request ${reqItem.requestId}: "${oldCompany}" -> "${reqItem.targetName}"`);

    const updatedCustomer = {
      ...(data.customer || {}),
      company: reqItem.targetName
    };
    await updateDoc(reqRef, {
      customer: updatedCustomer
    });
    console.log(`✅ Updated Request ${reqItem.requestId}`);
  }

  console.log("\n=== MIGRATION COMPLETE ===");
  await terminate(db);
  process.exit(0);
}

migrate().catch(async (err) => {
  console.error("Migration failed:", err);
  await terminate(db);
  process.exit(1);
});

