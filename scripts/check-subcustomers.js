import { initializeApp } from 'firebase/app';
import { initializeFirestore, collection, getDocs, terminate } from 'firebase/firestore';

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

async function run() {
  console.log("Connecting to Firestore database 'lpoconnect' in project 'mp-lpo-connect'...");
  try {
    const lposSnap = await getDocs(collection(db, "lpo"));
    console.log(`Found ${lposSnap.size} LPO(s).\n`);

    let totalSubcustomers = 0;
    let lpoPayingSubcustomers = 0;
    let lpoPayingWithPrefix = 0;
    let lpoPayingWithoutPrefix = 0;
    let customerPayingWithPrefix = 0;
    let customerPayingWithoutPrefix = 0;
    let otherBilling = 0;

    const prefixRegex = /^lpo\s*-\s*/i;
    const matchingRecords = [];

    for (const lpoDoc of lposSnap.docs) {
      const lpoData = lpoDoc.data();
      const lpoId = lpoDoc.id;
      const lpoName = lpoData.name || lpoData.companyName || lpoId;

      const custSnap = await getDocs(collection(db, `lpo/${lpoId}/customers`));
      totalSubcustomers += custSnap.size;

      for (const cDoc of custSnap.docs) {
        const c = cDoc.data();
        const compName = c.companyName || c.company_name || c.name || "";
        const billing = (c.billing || "").toLowerCase();
        const hasPrefix = prefixRegex.test(compName);

        if (billing === "lpo") {
          lpoPayingSubcustomers++;
          if (hasPrefix) {
            lpoPayingWithPrefix++;
            matchingRecords.push({
              lpoId,
              lpoName,
              customerId: cDoc.id,
              companyName: compName,
              billing: c.billing,
              status: c.status || "N/A"
            });
          } else {
            lpoPayingWithoutPrefix++;
          }
        } else if (billing === "customer") {
          if (hasPrefix) {
            customerPayingWithPrefix++;
          } else {
            customerPayingWithoutPrefix++;
          }
        } else {
          otherBilling++;
          if (hasPrefix) {
            matchingRecords.push({
              lpoId,
              lpoName,
              customerId: cDoc.id,
              companyName: compName,
              billing: c.billing || "undefined",
              status: c.status || "N/A"
            });
          }
        }
      }
    }

    console.log("=== RESULTS: LPO CONNECT DATABASE (`lpoconnect`) ===");
    console.log(`Total Subcustomers: ${totalSubcustomers}`);
    console.log(`LPO-paying Subcustomers: ${lpoPayingSubcustomers}`);
    console.log(`  - With 'LPO - ' prefix: ${lpoPayingWithPrefix}`);
    console.log(`  - Without 'LPO - ' prefix: ${lpoPayingWithoutPrefix}`);
    console.log(`Customer-paying Subcustomers: ${customerPayingWithPrefix + customerPayingWithoutPrefix}`);
    console.log(`  - With 'LPO - ' prefix: ${customerPayingWithPrefix}`);
    console.log(`  - Without 'LPO - ' prefix: ${customerPayingWithoutPrefix}`);
    if (otherBilling > 0) {
      console.log(`Other/Unspecified Billing: ${otherBilling}`);
    }
    console.log("\nDetails of LPO-paying subcustomers with 'LPO - ' prefix:");
    console.table(matchingRecords);

    // Also check requests collection
    console.log("\nChecking 'requests' collection...");
    const reqSnap = await getDocs(collection(db, "requests"));
    let reqLpoPayingWithPrefix = 0;
    let reqLpoPayingTotal = 0;
    const matchingRequests = [];

    for (const rDoc of reqSnap.docs) {
      const r = rDoc.data();
      const billing = (r.billing || "").toLowerCase();
      const company = r.customer?.company || "";
      const hasPrefix = prefixRegex.test(company);

      if (billing === "lpo") {
        reqLpoPayingTotal++;
        if (hasPrefix) {
          reqLpoPayingWithPrefix++;
          matchingRequests.push({
            requestId: rDoc.id,
            lpoId: r.lpo_id,
            company,
            date: r.date,
            status: r.status
          });
        }
      }
    }
    console.log(`Total LPO-paying Requests: ${reqLpoPayingTotal}`);
    console.log(`  - With 'LPO - ' in customer.company: ${reqLpoPayingWithPrefix}`);
    if (matchingRequests.length > 0) {
      console.log("Sample matching requests (up to 10):");
      console.table(matchingRequests.slice(0, 10));
    }

  } catch (error) {
    console.error("Execution error:", error);
  } finally {
    await terminate(db);
    process.exit(0);
  }
}

run();

