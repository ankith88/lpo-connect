import * as admin from "firebase-admin";
import { getFirestore } from "firebase-admin/firestore";
import { onCall, HttpsError, onRequest } from "firebase-functions/v2/https";
import { onDocumentUpdated, onDocumentCreated } from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { setGlobalOptions } from "firebase-functions/v2";
import { defineSecret } from "firebase-functions/params";
import * as nodemailer from "nodemailer";
import { connect, ImapSimple } from "imap-simple";
import { simpleParser } from "mailparser";

// Initialize admin once
if (admin.apps.length === 0) {
  admin.initializeApp();
}

// Set global options
setGlobalOptions({ region: "us-central1" });

// Database helper - Specify the named database if needed
const getDB = () => getFirestore("lpoconnect");

// ProspectPlus CRM Database helper (project: mailplus-outbound-leads-crm)
const getCrmDB = () => {
  const existingApp = admin.apps.find((a) => a?.name === "crmApp");
  const crmApp =
    existingApp ||
    admin.initializeApp(
      {
        projectId: "mailplus-outbound-leads-crm",
      },
      "crmApp"
    );
  return getFirestore(crmApp);
};

// Secrets
const gmailAppPassword = defineSecret("GMAIL_APP_PASSWORD");
const netsuiteApiKey = defineSecret("NETSUITE_API_KEY");
const geminiApiKey = defineSecret("GEMINI_API_KEY"); // For AI summarization

// Communication Helpers
const logCommunication = async (data: {
  from: string;
  to: string | string[];
  subject: string;
  body: string;
  type: 'sent' | 'received';
  metadata: any;
  threadId?: string;
  timestamp?: Date;
}) => {
  const db = getDB();
  const metadata = { ...(data.metadata || {}) };

  // 1. Enrich LPO Name if missing
  if (metadata.lpoId && !metadata.lpoName) {
    try {
      const lpoDoc = await db.collection("lpo").doc(metadata.lpoId).get();
      if (lpoDoc.exists) {
        metadata.lpoName = lpoDoc.data()?.name;
      }
    } catch (e) {
      console.error("[Enrichment] LPO error:", e);
    }
  }

  // 2. Enrich Customer Name (Company Name) if missing
  if (metadata.lpoId && metadata.customerId && !metadata.companyName) {
    try {
      const cid = metadata.customerId;
      const cidStr = cid.toString();
      const cidNum = parseInt(cidStr);

      const custQuery = db.collection("lpo").doc(metadata.lpoId).collection("customers");

      // Try companyId
      let custSnap = await custQuery.where("companyId", "in", [cidStr, cidNum]).limit(1).get();

      // Try customerInternalId fallback
      if (custSnap.empty) {
        custSnap = await custQuery.where("customerInternalId", "in", [cidStr, cidNum]).limit(1).get();
      }

      if (!custSnap.empty) {
        const custData = custSnap.docs[0].data();
        metadata.companyName = custData.companyName || custData.company_name;
      }
    } catch (e) {
      console.error("[Enrichment] Customer error:", e);
    }
  }

  await db.collection("communications").add({
    ...data,
    metadata,
    timestamp: data.timestamp || admin.firestore.FieldValue.serverTimestamp(),
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
    threadId: data.threadId || `thread_${Date.now()}`
  });
};

const injectMetadataTag = (html: string, metadata: any) => {
  if (!metadata) return html;
  const tag = `\n<!-- LPO_CONNECT_METADATA: ${JSON.stringify(metadata)} -->`;
  return html + tag;
};

// Logic: onJobRequestCreated (Email Automation)
export const onJobRequestCreated = onDocumentCreated({
  document: "requests/{requestId}",
  database: "lpoconnect",
  secrets: [gmailAppPassword],
}, async (event) => {
  const snapshot = event.data;
  const requestId = event.params.requestId;
  console.log(`[Trigger Check] onJobRequestCreated triggered for ID: ${requestId}`);

  if (!snapshot) {
    console.error(`[Trigger Error] No snapshot data for request ${requestId}`);
    return;
  }
  const data = snapshot.data() || {};

  // Server-side safety net: ensure any new sub-customer created via NetSuite 2527 is synced to ProspectPlus (`mailplus-outbound-leads-crm`)
  if (!data.isExistingCustomer && data.netsuiteCustomerId && data.lpo_id) {
    try {
      const lpoId = String(data.lpo_id).trim();
      const customerId = String(data.netsuiteCustomerId).trim();
      const db = getDB();
      let lpoDetails: Record<string, any> = {};

      const [lpoSnap, subCustSnap] = await Promise.all([
        db.collection("lpo").doc(lpoId).get(),
        db.collection("lpo").doc(lpoId).collection("customers").doc(customerId).get(),
      ]);
      if (lpoSnap.exists) lpoDetails = { ...lpoDetails, ...(lpoSnap.data() || {}) };
      if (subCustSnap.exists) lpoDetails = { ...lpoDetails, ...(subCustSnap.data() || {}) };

      const prospectPlusApiUrl =
        process.env.PROSPECTPLUS_API_URL ||
        "https://prospectplus.com.au/api/lpo-plus/create-subcustomer";

      const syncResp = await fetch(prospectPlusApiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lpoId,
          lpoName: data.lpoName || lpoDetails.lpoParentName || lpoDetails.name || "",
          lpoEmail: data.lpoEmail || lpoDetails.lpoContactEmail || lpoDetails.email || "",
          lpoDetails,
          existingNumericId: customerId,
          existingSalesRecordInternalId:
            lpoDetails.salesRecordInternalID || lpoDetails.salesRecordInternalId || undefined,
          customerEntityId: lpoDetails.customerEntityId || customerId,
          customer: data.customer || {},
          billing: data.billing || "lpo",
          jobType: data.jobType || "one-off",
          service: data.service || "site-to-lpo",
          serviceInternalId:
            data.serviceInternalId ||
            lpoDetails.lpoServicePMPOInternalID ||
            lpoDetails.lpoServiceAMPOInternalID ||
            lpoDetails.lpoServiceAMPOPMPOInternalID ||
            "",
          serviceRate: data.serviceRate || "",
          date: data.date,
          frequency: data.frequency || [],
          preferredTime: data.preferredTime || "",
          timeConstraintType: data.timeConstraintType || "AFTER",
        }),
      });
      const syncJson: any = await syncResp.json();
      if (syncResp.ok && syncJson?.success) {
        console.log(
          `[onJobRequestCreated] Verified ProspectPlus CRM sync for sub-customer ${customerId} (${syncJson.companyName})`
        );
        // Ensure request and lpoconnect sub-customer doc have the clean (unprefixed) company name in LPO Plus
        const cleanCompanyName = String(syncJson.companyName || data.customer?.company || "")
          .replace(/^lpo\s*-\s*/i, "")
          .trim();
        const updatedCustomer = {
          ...(data.customer || {}),
          company: cleanCompanyName || data.customer?.company,
          netsuiteId: customerId,
          franchisee: syncJson.franchisee || data.customer?.franchisee || "",
          franchiseeText: syncJson.franchiseeText || data.customer?.franchiseeText || "",
        };
        await snapshot.ref.set(
          {
            netsuiteCustomerId: customerId,
            customer: updatedCustomer,
          },
          { merge: true }
        );
        await db
          .collection("lpo")
          .doc(lpoId)
          .collection("customers")
          .doc(customerId)
          .set(
            {
              id: customerId,
              companyId: customerId,
              customerInternalId: customerId,
              netsuiteId: customerId,
              companyName: cleanCompanyName || updatedCustomer.company,
              company_name: cleanCompanyName || updatedCustomer.company,
              street: data.customer?.address || lpoDetails.address1 || "",
              address1: data.customer?.address || lpoDetails.address1 || "",
              address2: data.customer?.address2 || lpoDetails.address2 || "",
              franchisee: syncJson.franchisee || lpoDetails.franchisee || "",
              franchiseeText: syncJson.franchiseeText || lpoDetails.franchiseeText || "",
              services: syncJson.services || lpoDetails.services || [],
            },
            { merge: true }
          );
      }
    } catch (syncErr) {
      console.warn(
        `[onJobRequestCreated] Warning syncing sub-customer for request ${requestId}:`,
        syncErr
      );
    }
  }

  /*
    const customerEmail = data.customer?.email;
    const companyName = data.customer?.company || "Unknown Company";
    const firstName = data.customer?.firstName || "there";
    const serviceType = data.service || "Standard Service";
    const date = data.date || "To be confirmed";
  
    if (!customerEmail) {
      console.warn(`No customer email found for request ${requestId}. Skipping email confirmation.`);
      return;
    }
  
    console.log(`[Email Automation] Preparing confirmation for ${customerEmail} (Request: ${requestId})`);
  
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: "bookings@lpo.plus",
        pass: gmailAppPassword.value(),
      },
    });
  
    // Format service name for display
    const displayService = typeof serviceType === 'string' 
      ? serviceType.replace(/-/g, ' ').toUpperCase() 
      : "SERVICE REQUESTED";
  
    const mailOptions = {
      from: '"LPO.PLUS Bookings" <bookings@lpo.plus>',
      to: customerEmail,
      replyTo: "bookings@lpo.plus",
      subject: `Booking Confirmation: ${companyName} (${displayService})`,
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            .email-container {
              font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
              max-width: 600px;
              margin: 0 auto;
              background-color: #ffffff;
              border-radius: 12px;
              overflow: hidden;
              box-shadow: 0 4px 15px rgba(0,0,0,0.05);
              border: 1px solid #f0f0f0;
            }
            .header {
              background-color: #095c7b;
              padding: 40px 20px;
              text-align: center;
            }
            .header h1 {
              color: #ffffff;
              margin: 0;
              font-size: 24px;
              font-weight: 300;
              letter-spacing: 1px;
            }
            .header span {
              color: #EAF044;
              font-weight: bold;
            }
            .content {
              padding: 40px 30px;
              color: #333333;
              line-height: 1.6;
            }
            .greeting {
              font-size: 18px;
              margin-bottom: 20px;
              color: #095c7b;
            }
            .job-details {
              background-color: #f8fafb;
              border-radius: 8px;
              padding: 25px;
              margin: 30px 0;
              border-left: 4px solid #EAF044;
            }
            .detail-row {
              margin-bottom: 12px;
              display: flex;
            }
            .detail-label {
              font-weight: bold;
              width: 120px;
              color: #666;
              font-size: 13px;
              text-transform: uppercase;
            }
            .detail-value {
              color: #095c7b;
              font-weight: 600;
            }
            .button-container {
              text-align: center;
              margin: 40px 0;
            }
            .btn-primary {
              background-color: #EAF044;
              color: #095c7b;
              padding: 16px 32px;
              text-decoration: none;
              font-weight: bold;
              border-radius: 8px;
              display: inline-block;
              transition: background 0.3s;
              box-shadow: 0 4px 12px rgba(234, 240, 68, 0.3);
            }
            .footer {
              background-color: #f4f7f8;
              padding: 30px;
              text-align: center;
              font-size: 12px;
              color: #999;
            }
            .footer p {
              margin: 5px 0;
            }
            .social-links {
              margin-top: 20px;
            }
          </style>
        </head>
        <body>
          <div class="email-container">
            <div class="header">
              <h1>LPO<span>.PLUS</span></h1>
            </div>
            <div class="content">
              <div class="greeting">Booking Received</div>
              <p>Hello ${firstName},</p>
              <p>Thank you for choosing LPO.PLUS. We have received your job request for <strong>${companyName}</strong> and it is currently being processed by our dispatch team.</p>
              
              <div class="job-details">
                <div class="detail-row">
                  <span class="detail-label">Reference:</span>
                  <span class="detail-value">#${requestId.substring(0, 8).toUpperCase()}</span>
                </div>
                <div class="detail-row">
                  <span class="detail-label">Service:</span>
                  <span class="detail-value">${displayService}</span>
                </div>
                <div class="detail-row">
                  <span class="detail-label">Date:</span>
                  <span class="detail-value">${date}</span>
                </div>
              </div>
  
              <p>You can track the live status of your request, view logistics details, or chat directly with your operator through our portal.</p>
              
              <!--
              <div class="button-container">
                <a href="https://mp-lpo-connect.web.app/request/${requestId}" class="btn-primary">
                  VIEW JOB DETAILS
                </a>
              </div>
              -->
  
              <p style="font-size: 14px; color: #666;">If you need to make any urgent changes, please reply to this email or use the chat feature in the portal.</p>
            </div>
            <div class="footer">
              <p><strong>LPO.PLUS</strong> | Premium Logistics Solutions</p>
              <p>Powered by MailPlus Australia</p>
              <p style="margin-top: 15px;">&copy; ${new Date().getFullYear()} LPO.PLUS. All rights reserved.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };
  
    try {
      const info = await transporter.sendMail(mailOptions);
      console.log(`[Email Success] Confirmation sent to ${customerEmail}. Message ID: ${info.messageId}`);
    } catch (error) {
      console.error(`[Email Error] Failed to send confirmation to ${customerEmail}:`, error);
      // Log more details if it's an auth error
      if (error instanceof Error && error.message.includes('Invalid login')) {
        console.error("CRITICAL: Gmail SMTP Authentication failed. Please verify the GMAIL_APP_PASSWORD secret.");
      }
    }
  */
});

// Logic: onCustomerActive
export const onCustomerActive = onDocumentUpdated({
  document: "lpo/{lpoId}/customers/{customerId}",
  database: "lpoconnect",
}, async (event) => {
  const newData = event.data?.after.data();
  const oldData = event.data?.before.data();

  if (!newData || !oldData) return;

  if (newData.status === "Active" && oldData.status !== "Active") {
    const netsuiteId = newData.companyId || newData.netsuiteId;
    const companyName = newData.companyName;

    if (!netsuiteId && !companyName) {
      console.log("No ID or name found for customer activation.");
      return;
    }

    const firestore = getDB();
    const requestsRef = firestore.collection("requests");
    const docsToUpdate: admin.firestore.QueryDocumentSnapshot[] = [];

    // 1. Match by NetSuite ID
    if (netsuiteId) {
      const snap = await requestsRef
        .where("netsuiteCustomerId", "==", netsuiteId)
        .where("status", "==", "awaiting-activation")
        .get();
      snap.docs.forEach((d) => docsToUpdate.push(d as admin.firestore.QueryDocumentSnapshot));
    }

    // 2. Match by Company Name
    if (companyName) {
      const snap = await requestsRef
        .where("customer.company", "==", companyName)
        .where("status", "==", "awaiting-activation")
        .get();
      snap.docs.forEach((d) => {
        if (!docsToUpdate.find((existing) => existing.id === d.id)) {
          docsToUpdate.push(d as admin.firestore.QueryDocumentSnapshot);
        }
      });
    }

    // 3. Match by Email (Fallback)
    const email = newData.email || newData.companyEmail;
    if (email) {
      const snap = await requestsRef
        .where("customer.email", "==", email)
        .where("status", "==", "awaiting-activation")
        .get();
      snap.docs.forEach((d) => {
        if (!docsToUpdate.find((existing) => existing.id === d.id)) {
          docsToUpdate.push(d as admin.firestore.QueryDocumentSnapshot);
        }
      });
    }

    if (docsToUpdate.length === 0) {
      console.log(`No queued requests found for customer: ${companyName} (${netsuiteId})`);
      return;
    }

    console.log(`Activating ${docsToUpdate.length} requests for ${companyName}`);
    const batch = firestore.batch();
    docsToUpdate.forEach((doc) => {
      batch.update(doc.ref, {
        status: "pending",
        activatedAt: admin.firestore.FieldValue.serverTimestamp(),
        activationReason: "Customer became Active",
      });
    });

    await batch.commit();
    console.log("Batch activation complete.");
  }
});

// Logic: onCustomerCancelled
export const onCustomerCancelled = onDocumentUpdated({
  document: "lpo/{lpoId}/customers/{customerId}",
  database: "lpoconnect",
  secrets: [gmailAppPassword],
}, async (event) => {
  const newData = event.data?.after.data();
  const oldData = event.data?.before.data();
  const { lpoId, customerId } = event.params;

  if (!newData || !oldData) return;

  if (newData.status === "cancelled" && oldData.status !== "cancelled") {
    console.log(`[Customer Cancellation] Triggered for ${newData.companyName} (${customerId})`);

    const db = getDB();

    // Get LPO Name
    let lpoName = "Unknown LPO";
    try {
      const lpoDoc = await db.collection("lpo").doc(lpoId).get();
      if (lpoDoc.exists) {
        lpoName = lpoDoc.data()?.name || lpoName;
      }
    } catch (e) {
      console.error("Error fetching LPO name:", e);
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: "bookings@lpo.plus",
        pass: gmailAppPassword.value(),
      },
    });

    const customerName = newData.companyName || newData.company_name || "Unknown Customer";
    const netsuiteId = newData.companyId || newData.customerInternalId || newData.netsuiteId || "N/A";
    const reason = newData.cancellationReason || "No reason provided";
    const notes = newData.cancellationNotes || "No notes provided";

    const rawZeeDetails = newData.linkedZeeDetails;
    const zeeEntries: string[] = Array.isArray(rawZeeDetails)
      ? rawZeeDetails.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : typeof rawZeeDetails === "string" && rawZeeDetails.trim().length > 0
        ? [rawZeeDetails]
        : [];

    const zeeNames: string[] = [];
    const zeeEmails: string[] = [];
    for (const entry of zeeEntries) {
      const [name, email] = entry.split(",").map((s: string) => s.trim());
      if (name) zeeNames.push(name);
      if (email) zeeEmails.push(email);
    }
    const zeeName = [...new Set(zeeNames)].join(", ");
    const uniqueZeeEmails = [...new Set(zeeEmails)];

    const recipients = ["mailplusit@mailplus.com.au"];
    if (uniqueZeeEmails.length > 0) {
      recipients.unshift(...uniqueZeeEmails); // Primary recipient is the franchisee
    }

    const mailOptions = {
      from: '"LPO.PLUS Notifications" <bookings@lpo.plus>',
      to: recipients.join(','),
      cc: "mailplusit@mailplus.com.au", // Ensure mailplusit is always CC'd
      subject: `CUSTOMER CANCELLED: ${customerName} (${lpoName})`,
      html: `
        <div style="font-family: sans-serif; line-height: 1.6; color: #333;">
          <p>Hello ${zeeName || 'Franchisee'},</p>
          <h2 style="color: #dc2626;">Customer Cancellation Notification</h2>
          <p>The following customer has been cancelled in the LPO.PLUS system.</p>
          
          <div style="background: #f8f9fa; padding: 20px; border-radius: 8px; border: 1px solid #e9ecef; margin: 20px 0;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="padding: 8px 0; color: #666; width: 180px;"><strong>Customer Name:</strong></td>
                <td>${customerName}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #666;"><strong>NetSuite Internal ID:</strong></td>
                <td>${netsuiteId}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #666;"><strong>LPO:</strong></td>
                <td>${lpoName}</td>
              </tr>
              <tr>
                <td style="padding: 8px 0; color: #666;"><strong>Reason:</strong></td>
                <td>${reason}</td>
              </tr>
            </table>
          </div>

          <div style="background: #fffbeb; padding: 20px; border-radius: 8px; border: 1px solid #fef3c7; margin: 20px 0;">
            <p><strong>Cancellation Notes:</strong></p>
            <p style="white-space: pre-wrap; font-style: italic;">${notes}</p>
          </div>

          <hr style="border: 0; border-top: 1px solid #eee; margin: 30px 0;">
          <p style="font-size: 12px; color: #999;">
            <strong>System Metadata:</strong><br>
            LPO ID: ${lpoId}<br>
            Customer ID: ${customerId}
          </p>
        </div>
      `,
    };

    try {
      await transporter.sendMail(mailOptions);
      console.log(`[Email Success] Cancellation email sent for ${customerName}`);

      // Log to communications
      await logCommunication({
        from: "bookings@lpo.plus",
        to: mailOptions.to,
        subject: mailOptions.subject,
        body: mailOptions.html,
        type: 'sent',
        metadata: {
          lpoId,
          customerId,
          companyName: customerName,
          type: 'cancellation_notification'
        }
      });
    } catch (error) {
      console.error(`[Email Error] Failed to send cancellation email:`, error);
    }
  }
});

// Logic: onCustomerAddressUpdated
export const onCustomerAddressUpdated = onDocumentUpdated({
  document: "lpo/{lpoId}/customers/{customerId}",
  database: "lpoconnect",
  secrets: [gmailAppPassword],
}, async (event) => {
  const newData = event.data?.after.data();
  const oldData = event.data?.before.data();
  const { lpoId, customerId } = event.params;

  if (!newData || !oldData) return;

  const oldStreet = oldData.address1 || oldData.address?.street || "";
  const oldSuburb = oldData.city || oldData.address?.suburb || "";
  const oldState = oldData.state || oldData.address?.state || "";
  const oldPostcode = oldData.postcode || oldData.zip || oldData.address?.postcode || "";

  const newStreet = newData.address1 || newData.address?.street || "";
  const newSuburb = newData.city || newData.address?.suburb || "";
  const newState = newData.state || newData.address?.state || "";
  const newPostcode = newData.postcode || newData.zip || newData.address?.postcode || "";

  const addressChanged = 
    oldStreet !== newStreet || 
    oldSuburb !== newSuburb || 
    oldState !== newState || 
    oldPostcode !== newPostcode;

  if (!addressChanged) return;

  console.log(`[Address Update] Triggered for ${newData.companyName} (${customerId})`);

  const db = getDB();

  let lpoName = "Unknown LPO";
  let rawTerritories: any[] = [];
  try {
    const lpoDoc = await db.collection("lpo").doc(lpoId).get();
    if (lpoDoc.exists) {
      const lpoData = lpoDoc.data();
      lpoName = lpoData?.name || lpoName;
      
      const territoryJSON = lpoData?.franchiseeTerritoryJSON;
      if (territoryJSON) {
        if (Array.isArray(territoryJSON)) {
          rawTerritories = territoryJSON;
        } else {
          try {
            const parsed = JSON.parse(territoryJSON);
            rawTerritories = Array.isArray(parsed) ? parsed : [];
          } catch (e) {
            console.error("Failed to parse territory JSON:", e);
          }
        }
      }
    }
  } catch (e) {
    console.error("Error fetching LPO:", e);
  }

  const parsedTerritories = rawTerritories.map(item => {
    if (typeof item === 'string') {
      const parts = item.split(',');
      const suburb = parts[0]?.trim() || '';
      const rest = parts[1]?.trim() || '';
      const restParts = rest.split(' ');
      const state = restParts[0] || '';
      const postcode = restParts[restParts.length - 1] || '';
      return { suburb, state, postcode };
    }
    return {
      suburb: item.suburb || '',
      state: item.state || '',
      postcode: item.postcode || ''
    };
  });

  const cleanNewSuburb = newSuburb.trim().toUpperCase();
  const cleanNewState = newState.trim().toUpperCase();
  const cleanNewPostcode = newPostcode.toString().trim();

  const isCovered = parsedTerritories.some(t => {
    return t.suburb.toUpperCase() === cleanNewSuburb && 
           t.state.toUpperCase() === cleanNewState && 
           t.postcode === cleanNewPostcode;
  });

  const customerName = newData.companyName || newData.company_name || "Unknown Customer";
  const netsuiteId = newData.companyId || newData.customerInternalId || newData.netsuiteId || "N/A";

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: "bookings@lpo.plus",
      pass: gmailAppPassword.value(),
    },
  });

  const coverageMessage = isCovered
    ? `<div style="background: #e6f4ea; border: 1px solid #34a853; color: #137333; padding: 15px; border-radius: 8px; margin-top: 15px;">
        <strong>Address Coverage Verified:</strong> The new address matches the LPO's suburb mapping. The user can create jobs immediately.
       </div>`
    : `<div style="background: #fce8e6; border: 1px solid #ea4335; color: #c5221f; padding: 15px; border-radius: 8px; margin-top: 15px;">
        <strong>Address Coverage Warning:</strong> Warning: The new address matches suburb and state but not the exact postcode, or is not in the suburb mapping. Because of this, the LPO cannot create jobs for this customer.
       </div>`;

  const mailOptions = {
    from: '"LPO.PLUS Notifications" <bookings@lpo.plus>',
    to: "mailplusit@mailplus.com.au",
    subject: `CUSTOMER ADDRESS UPDATED: ${customerName} (${lpoName})`,
    html: `
      <div style="font-family: sans-serif; line-height: 1.6; color: #333;">
        <h2>Customer Address Update Notification</h2>
        <p>A customer's address has been updated in the LPO.PLUS system.</p>
        
        <div style="background: #f8f9fa; padding: 20px; border-radius: 8px; border: 1px solid #e9ecef; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; color: #666; width: 180px;"><strong>Customer Name:</strong></td>
              <td>${customerName}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #666;"><strong>NetSuite ID:</strong></td>
              <td>${netsuiteId}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #666;"><strong>LPO Name (ID):</strong></td>
              <td>${lpoName} (${lpoId})</td>
            </tr>
          </table>
        </div>

        <div style="margin: 20px 0; display: flex; gap: 20px;">
          <div style="flex: 1; background: #f1f3f4; padding: 15px; border-radius: 8px; border: 1px solid #dadce0;">
            <h4 style="margin-top: 0; color: #5f6368;">Old Address</h4>
            <p style="margin-bottom: 0;">
              ${oldStreet}<br>
              ${oldSuburb} ${oldState} ${oldPostcode}
            </p>
          </div>
          <div style="flex: 1; background: #f1f3f4; padding: 15px; border-radius: 8px; border: dadce0;">
            <h4 style="margin-top: 0; color: #5f6368;">New Address</h4>
            <p style="margin-bottom: 0;">
              ${newStreet}<br>
              ${newSuburb} ${newState} ${newPostcode}
            </p>
          </div>
        </div>

        ${coverageMessage}

        <hr style="border: 0; border-top: 1px solid #eee; margin: 30px 0;">
        <p style="font-size: 12px; color: #999;">
          LPO ID: ${lpoId}<br>
          Customer ID: ${customerId}
        </p>
      </div>
    `,
  };

  try {
    await transporter.sendMail(mailOptions);
    console.log(`[Email Success] Address update email sent for ${customerName}`);

    await logCommunication({
      from: "bookings@lpo.plus",
      to: mailOptions.to,
      subject: mailOptions.subject,
      body: mailOptions.html,
      type: 'sent',
      metadata: {
        lpoId,
        customerId,
        companyName: customerName,
        type: 'address_update_notification'
      }
    });
  } catch (error) {
    console.error(`[Email Error] Failed to send address update email:`, error);
  }
});

// Logic: sendEmailFromNetSuite (NetSuite API)
export const sendEmailFromNetSuite = onRequest({
  secrets: [gmailAppPassword, netsuiteApiKey],
  cors: true, // Allow cross-origin requests from NetSuite
}, async (req, res) => {
  // 1. Security Check
  const providedKey = req.headers['x-api-key'] || req.query.api_key;
  if (!providedKey || providedKey !== netsuiteApiKey.value()) {
    console.warn("Unauthorized attempt to call NetSuite Email API");
    res.status(401).send({ success: false, message: "Unauthorized. Please provide a valid X-API-KEY." });
    return;
  }

  // 2. Parse and Validate Body
  const { to, cc, subject, html, metadata } = req.body;

  if (!to || !subject || !html) {
    res.status(400).send({ success: false, message: "Missing required fields: to, subject, or html." });
    return;
  }

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: "bookings@lpo.plus",
      pass: gmailAppPassword.value(),
    },
  });

  const taggedHtml = injectMetadataTag(html, metadata);

  const mailOptions = {
    from: '"LPO.PLUS" <bookings@lpo.plus>',
    to: Array.isArray(to) ? to.join(',') : to,
    cc: cc ? (Array.isArray(cc) ? cc.join(',') : cc) : undefined,
    subject: metadata?.jobId ? `[Ref: ${metadata.jobId}] ${subject}` : subject,
    html: taggedHtml,
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log("NetSuite Email sent:", info.messageId);

    // Log to communications
    await logCommunication({
      from: "bookings@lpo.plus",
      to: mailOptions.to,
      subject: mailOptions.subject,
      body: taggedHtml,
      type: 'sent',
      metadata: metadata || {}
    });

    res.status(200).send({ success: true, messageId: info.messageId });
  } catch (error: any) {
    console.error("Error sending NetSuite email:", error);
    res.status(500).send({ success: false, message: error.message });
  }
});

// Logic: callNetSuite
export const callNetSuite = onCall({ invoker: "public" }, async (request) => {
  await validateActiveUser(request.auth);

  const { url } = request.data;
  if (!url || typeof url !== "string") {
    throw new HttpsError("invalid-argument", "The function must be called with a 'url' argument.");
  }

  if (!url.startsWith("https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl")) {
    throw new HttpsError("invalid-argument", "Invalid NetSuite URL.");
  }

  console.log(`Calling NetSuite URL: ${url}`);
  try {
    const response = await fetch(url);
    const text = await response.text();
    if (!response.ok) {
      console.error(`NetSuite Proxy HTTP ${response.status}:`, text.slice(0, 500));
      throw new HttpsError("internal", `NetSuite API returned HTTP ${response.status}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      return { ok: true, raw: text };
    }
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    console.error("NetSuite Proxy Error:", error);
    throw new HttpsError("internal", "Failed to communicate with NetSuite API.");
  }
});

// Logic: onChatMessageSent
export const onChatMessageSent = onDocumentUpdated({
  document: "requests/{requestId}",
  database: "lpoconnect",
}, async (event) => {
  const afterData = event.data?.after.data();
  const beforeData = event.data?.before.data();

  if (!afterData || !beforeData) return;

  const afterChat = afterData.chat || [];
  const beforeChat = beforeData.chat || [];

  if (afterChat.length > beforeChat.length) {
    const lastMessage = afterChat[afterChat.length - 1];
    const sender = lastMessage.sender;
    const text = lastMessage.text;
    const requestId = event.params.requestId;
    const refId = requestId.slice(0, 8).toUpperCase();
    const clickAction = `https://lpo.plus/request/${requestId}`;

    const messaging = admin.messaging();
    const db = getDB();

    if (sender === 'user') {
      const lpoId = afterData.lpo_id;
      if (!lpoId) return;

      const usersSnapshot = await db.collection('users')
        .where('lpo_id', '==', lpoId)
        .get();

      const tokens: string[] = [];
      usersSnapshot.forEach(doc => {
        const userData = doc.data();
        if (userData.fcmTokens && Array.isArray(userData.fcmTokens)) {
          tokens.push(...userData.fcmTokens);
        }
      });

      const uniqueTokens = [...new Set(tokens)].filter(t => !!t);
      console.log(`[Notification] Found ${uniqueTokens.length} unique operator tokens for LPO: ${lpoId}`);

      if (uniqueTokens.length > 0) {
        const payload: admin.messaging.MulticastMessage = {
          notification: {
            title: `[Ref: #${refId}] New message from ${afterData.customer.company}`,
            body: text,
          },
          data: {
            title: `[Ref: #${refId}] New message from ${afterData.customer.company}`,
            body: text,
            link: clickAction
          },
          webpush: {
            fcmOptions: {
              link: clickAction
            }
          },
          tokens: uniqueTokens
        };

        const response = await messaging.sendEachForMulticast(payload);
        console.log(`Successfully sent ${response.successCount} operator notifications.`);

        if (response.failureCount > 0) {
          console.error(`Failed to send ${response.failureCount} operator notifications.`);
          response.responses.forEach((resp, idx) => {
            if (!resp.success) {
              console.error(`Token Index ${idx} Error:`, resp.error);
            }
          });
        }
      }
    } else if (sender === 'operator') {
      const tokens = (afterData.customerTokens || []) as string[];
      const uniqueTokens = [...new Set(tokens)].filter(t => !!t);
      console.log(`[Notification] Found ${uniqueTokens.length} customer tokens for Request: ${requestId}`);

      if (uniqueTokens.length > 0) {
        const payload: admin.messaging.MulticastMessage = {
          notification: {
            title: `[Ref: #${refId}] Message from LPO`,
            body: text,
          },
          data: {
            title: `[Ref: #${refId}] Message from LPO`,
            body: text,
            link: clickAction
          },
          webpush: {
            fcmOptions: {
              link: clickAction
            }
          },
          tokens: uniqueTokens
        };

        const response = await messaging.sendEachForMulticast(payload);
        console.log(`Successfully sent ${response.successCount} customer notifications.`);

        if (response.failureCount > 0) {
          console.error(`Failed to send ${response.failureCount} customer notifications.`);
          response.responses.forEach((resp, idx) => {
            if (!resp.success) {
              console.error(`Token Index ${idx} Error:`, resp.error);
            }
          });
        }
      }
    }
  }
});

// Logic: onNewTimeProposed (Email Notification when franchisee proposes a new time)
export const onNewTimeProposed = onDocumentUpdated({
  document: "requests/{requestId}",
  database: "lpoconnect",
  secrets: [gmailAppPassword],
}, async (event) => {
  const afterData = event.data?.after.data();
  const beforeData = event.data?.before.data();

  if (!afterData || !beforeData) return;

  const requestId = event.params.requestId;

  // Trigger only when status changes to 'new-time-proposed'
  if (afterData.status === "new-time-proposed" && beforeData.status !== "new-time-proposed") {
    const lpoId = afterData.lpo_id;
    const companyName = afterData.customer?.company || "Valued Customer";
    const firstName = afterData.customer?.firstName || "there";
    const proposedTime = afterData.preferredTime || "To be confirmed";
    const date = afterData.date || "To be confirmed";
    const serviceType = afterData.service || "Standard Service";

    const db = getDB();
    const recipientEmails: string[] = [];

    // 1. Fetch user emails matching lpo_id from users collection
    if (lpoId) {
      try {
        const usersSnap = await db.collection("users")
          .where("lpo_id", "==", lpoId)
          .get();

        usersSnap.forEach((doc) => {
          const userData = doc.data();
          if (userData.email && typeof userData.email === "string") {
            recipientEmails.push(userData.email.trim());
          }
        });
      } catch (err) {
        console.error(`[New Time Proposed] Error fetching users for lpo_id ${lpoId}:`, err);
      }
    }

    // 2. Fallback to customer email on request if no user email found
    if (recipientEmails.length === 0) {
      const fallbackEmail = afterData.customer?.email || afterData.email;
      if (fallbackEmail) {
        recipientEmails.push(fallbackEmail.trim());
      }
    }

    const uniqueRecipients = [...new Set(recipientEmails)].filter(Boolean);

    if (uniqueRecipients.length === 0) {
      console.warn(`[New Time Proposed] No user or customer email found for request ${requestId} (lpo_id: ${lpoId}). Skipping email notification.`);
      return;
    }

    console.log(`[Email Automation] Preparing new-time-proposed email for ${uniqueRecipients.join(', ')} (Request: ${requestId}, lpo_id: ${lpoId})`);

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: "bookings@lpo.plus",
        pass: gmailAppPassword.value(),
      },
    });

    const displayService = typeof serviceType === 'string' 
      ? serviceType.replace(/-/g, ' ').toUpperCase() 
      : "SERVICE REQUESTED";

    const refId = requestId.slice(0, 8).toUpperCase();
    const portalUrl = `https://lpo.plus/request/${requestId}`;

    const mailOptions = {
      from: '"LPO.PLUS Notifications" <bookings@lpo.plus>',
      to: uniqueRecipients.join(','),
      cc: "dispatcher@mailplus.com.au",
      replyTo: "dispatcher@mailplus.com.au",
      subject: `New Time Proposed for Job Request #${refId} - ${companyName}`,
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            .email-container {
              font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
              max-width: 600px;
              margin: 0 auto;
              background-color: #ffffff;
              border-radius: 12px;
              overflow: hidden;
              box-shadow: 0 4px 15px rgba(0,0,0,0.05);
              border: 1px solid #f0f0f0;
            }
            .header {
              background-color: #095c7b;
              padding: 40px 20px;
              text-align: center;
            }
            .header h1 {
              color: #ffffff;
              margin: 0;
              font-size: 24px;
              font-weight: 300;
              letter-spacing: 1px;
            }
            .header span {
              color: #EAF044;
              font-weight: bold;
            }
            .content {
              padding: 40px 30px;
              color: #333333;
              line-height: 1.6;
            }
            .greeting {
              font-size: 18px;
              margin-bottom: 20px;
              color: #095c7b;
              font-weight: bold;
            }
            .job-details {
              background-color: #f8fafb;
              border-radius: 8px;
              padding: 25px;
              margin: 30px 0;
              border-left: 4px solid #EAF044;
            }
            .detail-row {
              margin-bottom: 12px;
              display: flex;
            }
            .detail-label {
              font-weight: bold;
              width: 140px;
              color: #666;
              font-size: 13px;
              text-transform: uppercase;
            }
            .detail-value {
              color: #095c7b;
              font-weight: 600;
            }
            .button-container {
              text-align: center;
              margin: 35px 0;
            }
            .btn-primary {
              background-color: #095c7b;
              color: #ffffff !important;
              padding: 16px 32px;
              text-decoration: none;
              font-weight: bold;
              border-radius: 8px;
              display: inline-block;
              box-shadow: 0 4px 12px rgba(9, 92, 123, 0.3);
            }
            .footer {
              background-color: #f4f7f8;
              padding: 30px;
              text-align: center;
              font-size: 12px;
              color: #999;
            }
            .footer p {
              margin: 5px 0;
            }
          </style>
        </head>
        <body>
          <div class="email-container">
            <div class="header">
              <h1>LPO<span>.PLUS</span></h1>
            </div>
            <div class="content">
              <div class="greeting">Action Needed: New Time Proposed</div>
              <p>Hello ${firstName},</p>
              <p>The franchisee operator assigned to your job request for <strong>${companyName}</strong> has proposed a new service time.</p>
              
              <div class="job-details">
                <div class="detail-row">
                  <span class="detail-label">Reference ID:</span>
                  <span class="detail-value">#${refId}</span>
                </div>
                <div class="detail-row">
                  <span class="detail-label">Service:</span>
                  <span class="detail-value">${displayService}</span>
                </div>
                <div class="detail-row">
                  <span class="detail-label">Scheduled Date:</span>
                  <span class="detail-value">${date}</span>
                </div>
                <div class="detail-row">
                  <span class="detail-label">Proposed Time:</span>
                  <span class="detail-value" style="color: #d97706; font-size: 16px;">${proposedTime}</span>
                </div>
              </div>

              <p>Please review and accept this proposed time in the portal or chat directly with the team if you have any questions.</p>
              
              <div class="button-container">
                <a href="${portalUrl}" class="btn-primary">
                  REVIEW & ACCEPT PROPOSED TIME
                </a>
              </div>

              <p style="font-size: 14px; color: #666;">If you need to make any urgent changes, please reply directly to this email or contact us at <a href="mailto:dispatcher@mailplus.com.au">dispatcher@mailplus.com.au</a>.</p>
            </div>
            <div class="footer">
              <p><strong>LPO.PLUS</strong> | Premium Logistics Solutions</p>
              <p>Powered by MailPlus Australia</p>
              <p style="margin-top: 15px;">&copy; ${new Date().getFullYear()} LPO.PLUS. All rights reserved.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };

    try {
      const info = await transporter.sendMail(mailOptions);
      console.log(`[Email Success] New-time-proposed email sent to ${uniqueRecipients.join(', ')} (CC: dispatcher@mailplus.com.au). Message ID: ${info.messageId}`);

      await logCommunication({
        from: "bookings@lpo.plus",
        to: uniqueRecipients,
        subject: mailOptions.subject,
        body: mailOptions.html,
        type: "sent",
        metadata: {
          requestId,
          recipients: uniqueRecipients,
          lpoId: lpoId || null,
          companyName: afterData.customer?.company || null,
          status: "new-time-proposed",
          proposedTime
        }
      });
    } catch (error) {
      console.error(`[Email Error] Failed to send new-time-proposed email to ${uniqueRecipients.join(', ')}:`, error);
    }
  }
});

// Logic: updateJobStatus
export const updateJobStatus = onCall(async (request) => {
  await validateActiveUser(request.auth);

  const { jobId, collectionName, status, stops } = request.data;

  if (!jobId || !collectionName) {
    throw new HttpsError("invalid-argument", "jobId and collectionName are required.");
  }

  if (!['jobs', 'requests'].includes(collectionName)) {
    throw new HttpsError("invalid-argument", "collectionName must be either 'jobs' or 'requests'.");
  }

  const db = getDB();
  const docRef = db.collection(collectionName).doc(jobId);
  const docSnap = await docRef.get();

  if (!docSnap.exists) {
    throw new HttpsError("not-found", "Job not found.");
  }

  const jobData = docSnap.data();
  if (!jobData) {
    throw new HttpsError("internal", "Job data is empty.");
  }

  await assertLpoAccess(
    db,
    request.auth,
    jobData.lpo_id,
    "You do not have permission to update this job."
  );

  const updatedData: any = {
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  let currentStops = [...(jobData.stops || [])];
  let stopsUpdated = false;

  if (stops && Array.isArray(stops)) {
    stops.forEach((stopUpdate: { index: number, status: string }) => {
      const { index, status: stopStatus } = stopUpdate;
      if (currentStops[index]) {
        currentStops[index] = { ...currentStops[index], status: stopStatus };
        stopsUpdated = true;
      }
    });
    updatedData.stops = currentStops;
  }

  if (status) {
    updatedData.status = status;
  } else if (stopsUpdated) {
    const allCompleted = currentStops.every((s: any) => s.status === 'completed');
    const anyCompleted = currentStops.some((s: any) => s.status === 'completed');

    if (allCompleted) {
      updatedData.status = 'completed';
    } else if (anyCompleted) {
      updatedData.status = 'in-progress';
    }
  }

  await docRef.update(updatedData);

  return {
    success: true,
    jobId,
    status: updatedData.status || jobData.status,
    stopsUpdated
  };
});

// Logic: generateDailyScheduledJobs
export const generateDailyScheduledJobs = onSchedule({
  schedule: "5 5 * * *", // 5:05 AM every day
  timeZone: "Australia/Sydney", // Adjust to LPO timezone
}, async (event) => {
  const db = getDB();

  // Use Australia/Sydney timezone for date calculations
  const sydneyTimeFormatter = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short'
  });

  // parts will look like: [ { type: 'weekday', value: 'Wed' }, ... ]
  const parts = sydneyTimeFormatter.formatToParts(new Date());

  // Log parts as a string to see the internal structure in logs
  console.log("Time parts:", JSON.stringify(parts));

  let year = '';
  let month = '';
  let day = '';
  let todayDayName = '';

  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    if (part.type === 'month') month = part.value;
    if (part.type === 'day') day = part.value;
    if (part.type === 'weekday') todayDayName = part.value;
  }

  // Sometimes 'short' weekday returns "Wed." or "Wed", we just need the first 3 chars
  todayDayName = todayDayName.substring(0, 3);

  const todayStr = `${year}-${month}-${day}`;

  // Log the final calculated date and day name
  console.log(`Target Date: ${todayStr}, Day Name: ${todayDayName}`);

  const scheduledJobsRef = db.collection('scheduled_jobs');
  const jobsRef = db.collection('jobs');

  const snapshot = await scheduledJobsRef.where('status', 'in', ['accepted', 'awaiting-driver']).get();
  let generatedCount = 0;

  const batch = db.batch();
  let operationsInBatch = 0;

  for (const doc of snapshot.docs) {
    const template = doc.data();

    // Check if job is stopped or skipped today
    if (template.recurrenceStatus === 'stopped') continue;
    if (template.skippedDates && template.skippedDates.includes(todayStr)) continue;

    // Check if the template has started
    if (template.date > todayStr) continue;

    // Check if today matches the frequency
    if (template.frequency && Array.isArray(template.frequency) && template.frequency.includes(todayDayName)) {

      // Avoid duplicate generation for this exact template + date
      const existingInstances = await jobsRef
        .where('scheduledJobId', '==', doc.id)
        .where('date', '==', todayStr)
        .get();

      if (existingInstances.empty) {
        // Create new instance
        const newJobRef = jobsRef.doc();
        batch.set(newJobRef, {
          ...template, // Copies all fields including stops
          jobType: 'scheduled_instance',
          scheduledJobId: doc.id,
          date: todayStr,
          status: 'awaiting-driver',
          syncedWithNetSuite: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          jobAcceptedCustInternalId: template.jobAcceptedCustInternalId || null,
          serviceInternalId: template.serviceInternalId || null,
          operatorNetSuiteId: null,
          operatorName: null,
          operatorEmail: null,
          operatorPhone: null
        });

        generatedCount++;
        operationsInBatch++;

        // Firestore batch limit is 500
        if (operationsInBatch >= 450) {
          await batch.commit();
          operationsInBatch = 0;
        }
      }
    }
  }

  if (operationsInBatch > 0) {
    await batch.commit();
  }

  console.log(`Generated ${generatedCount} daily scheduled jobs for ${todayStr}`);
});

// Logic: sendSupportEmail
export const sendSupportEmail = onCall({
  secrets: [gmailAppPassword],
}, async (request) => {
  console.log("[Support Email] Function triggered");

  await validateActiveUser(request.auth);

  const { message, subject, jobId, metadata } = request.data;
  console.log(`[Support Email] Data: jobId=${jobId}, subject=${subject}`);

  if (!message) {
    console.warn("[Support Email] Missing message");
    throw new HttpsError("invalid-argument", "Message is required.");
  }

  try {
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: "bookings@lpo.plus",
        pass: gmailAppPassword.value(),
      },
    });

    const recipients = ["michael.mcdaid@mailplus.com.au", "kerry.oneill@mailplus.com.au", "dispatcher@mailplus.com.au"];

    // Build metadata section
    let metadataHtml = "";
    if (metadata) {
      metadataHtml = `
        <div style="background: #f8f9fa; padding: 15px; border-radius: 8px; margin-bottom: 20px; border: 1px solid #e9ecef;">
          <h4 style="margin-top: 0; color: #1A3D33;">Inquiry Metadata</h4>
          <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
            ${metadata.lpoName ? `<tr><td style="padding: 4px 0; color: #666; width: 150px;"><strong>LPO Name:</strong></td><td style="padding: 4px 0;">${metadata.lpoName}</td></tr>` : ""}
            ${metadata.companyName ? `<tr><td style="padding: 4px 0; color: #666;"><strong>Company:</strong></td><td style="padding: 4px 0;">${metadata.companyName}</td></tr>` : ""}
            ${metadata.contactName ? `<tr><td style="padding: 4px 0; color: #666;"><strong>Contact:</strong></td><td style="padding: 4px 0;">${metadata.contactName}</td></tr>` : ""}
            ${metadata.contactEmail ? `<tr><td style="padding: 4px 0; color: #666;"><strong>Contact Email:</strong></td><td style="padding: 4px 0;">${metadata.contactEmail}</td></tr>` : ""}
            ${metadata.contactPhone ? `<tr><td style="padding: 4px 0; color: #666;"><strong>Contact Phone:</strong></td><td style="padding: 4px 0;">${metadata.contactPhone}</td></tr>` : ""}
            ${metadata.serviceType ? `<tr><td style="padding: 4px 0; color: #666;"><strong>Service Type:</strong></td><td style="padding: 4px 0;">${metadata.serviceType}</td></tr>` : ""}
            ${metadata.billing ? `<tr><td style="padding: 4px 0; color: #666;"><strong>Billing:</strong></td><td style="padding: 4px 0;">${metadata.billing}</td></tr>` : ""}
            ${jobId ? `<tr><td style="padding: 4px 0; color: #666;"><strong>Job Reference:</strong></td><td style="padding: 4px 0;">${jobId}</td></tr>` : ""}
          </table>
        </div>
      `;
    }

    const mailOptions = {
      from: '"LPO.PLUS Support" <bookings@lpo.plus>',
      to: recipients.join(","),
      replyTo: "bookings@lpo.plus",
      subject: subject || `Inquiry from LPO.PLUS User${jobId ? ` (Job Ref: ${jobId})` : ""}`,
      html: `
        <div style="font-family: sans-serif; color: #333; line-height: 1.6; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #1A3D33;">New Support Inquiry</h2>
          <p><strong>User Email:</strong> ${request.auth.token.email || "Unknown User"}</p>
          
          ${metadataHtml}

          <p><strong>User Message:</strong></p>
          <div style="background: #fdfef0; padding: 20px; border-radius: 8px; border-left: 4px solid #EAF044; font-style: italic;">
            ${message.replace(/\n/g, '<br>')}
          </div>
          <hr style="border: 0; border-top: 1px solid #eee; margin: 30px 0;">
          <p style="font-size: 12px; color: #999;">This email was sent via LPO.PLUS Support System.</p>
        </div>
      `,
    };

    console.log("[Support Email] Sending via Nodemailer...");
    const info = await transporter.sendMail(mailOptions);
    console.log("Support Email sent:", info.messageId);

    // Log to communications
    await logCommunication({
      from: "bookings@lpo.plus",
      to: recipients.join(","),
      subject: mailOptions.subject,
      body: mailOptions.html,
      type: 'sent',
      metadata: {
        ...metadata,
        jobId,
        type: 'support_inquiry'
      }
    });

    return { success: true, messageId: info.messageId };
  } catch (error: any) {
    console.error("Error sending support email:", error);
    throw new HttpsError("internal", error.message);
  }
});

// Logic: sendTerritoryEscalation
export const sendTerritoryEscalation = onCall({
  secrets: [gmailAppPassword],
}, async (request) => {
  console.log("[Territory Escalation] Function triggered");

  await validateActiveUser(request.auth);

  const { companyData, serviceData, lpoId, lpoName } = request.data;
  console.log(`[Territory Escalation] Data for LPO: ${lpoId}`);

  if (!companyData || !lpoId) {
    console.warn("[Territory Escalation] Missing required data");
    throw new HttpsError("invalid-argument", "Missing required data: companyData or lpoId.");
  }

  await assertLpoAccess(
    getDB(),
    request.auth,
    String(lpoId).trim(),
    "You do not have permission to escalate for this LPO."
  );

  try {
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: "bookings@lpo.plus",
        pass: gmailAppPassword.value(),
      },
    });

    const recipients = ["mailplusit@mailplus.com.au", "michael.mcdaid@mailplus.com.au", "kerry.oneill@mailplus.com.au"];

    const street = (companyData.address || '').trim();
    const suburb = (companyData.suburb || '').trim();
    const state = (companyData.state || '').trim();
    const postcode = (companyData.postcode || '').trim();

    const suburbStatePostcode = [suburb, state, postcode].filter(Boolean).join(' ');
    let fullAddress = street;
    if (suburbStatePostcode) {
      if (street) {
        const alreadyIncludesLocation = suburb
          ? street.toLowerCase().includes(suburb.toLowerCase())
          : (postcode && street.includes(postcode));
        if (!alreadyIncludesLocation) {
          fullAddress = `${street}, ${suburbStatePostcode}`;
        }
      } else {
        fullAddress = suburbStatePostcode;
      }
    }

    const htmlContent = `
      <div style="font-family: sans-serif; color: #333; line-height: 1.6; max-width: 600px; margin: 0 auto;">
        <div style="background: #dc2626; padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
          <h1 style="color: #ffffff; margin: 0; font-size: 24px;">TERRITORY ESCALATION</h1>
        </div>
        
        <div style="padding: 20px; border: 1px solid #e9ecef; border-top: none; border-radius: 0 0 8px 8px;">
          <p>A manual review has been requested for a job address outside the standard territory of <strong>${lpoName || 'Unknown LPO'}</strong>.</p>
          
          <div style="background: #f8fafc; padding: 20px; border-radius: 8px; border: 1px solid #e2e8f0; margin: 20px 0;">
            <h3 style="margin-top: 0; color: #1e3a8a; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px;">Company Details</h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
              <tr><td style="padding: 8px 0; color: #64748b; width: 140px;"><strong>Company Name:</strong></td><td style="font-weight: 600;">${companyData.company}</td></tr>
              <tr><td style="padding: 8px 0; color: #64748b;"><strong>Address:</strong></td><td>${fullAddress || 'Not specified'}</td></tr>
              <tr><td style="padding: 8px 0; color: #64748b;"><strong>Contact Person:</strong></td><td>${companyData.firstName} ${companyData.lastName}</td></tr>
              <tr><td style="padding: 8px 0; color: #64748b;"><strong>Email:</strong></td><td>${companyData.email}</td></tr>
              <tr><td style="padding: 8px 0; color: #64748b;"><strong>Phone:</strong></td><td>${companyData.phone}</td></tr>
            </table>
          </div>

          <div style="background: #fffbeb; padding: 20px; border-radius: 8px; border: 1px solid #fef3c7; margin: 20px 0;">
            <h3 style="margin-top: 0; color: #92400e; border-bottom: 2px solid #fef3c7; padding-bottom: 8px;">Service Requirements</h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
              <tr><td style="padding: 8px 0; color: #64748b; width: 140px;"><strong>Service Type:</strong></td><td style="font-weight: 600;">${serviceData?.serviceName || 'Not specified'}</td></tr>
              <tr><td style="padding: 8px 0; color: #64748b;"><strong>Date:</strong></td><td>${serviceData?.date || 'Not specified'}</td></tr>
              <tr><td style="padding: 8px 0; color: #64748b;"><strong>Notes:</strong></td><td style="font-style: italic;">${serviceData?.notes || 'None'}</td></tr>
            </table>
          </div>

          <p style="font-size: 14px; color: #475569; margin-top: 30px;">
            Please review this request and contact the LPO or customer to resolve the territory discrepancy.
          </p>

          <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 30px 0;">
          <p style="font-size: 12px; color: #94a3b8; text-align: center;">
            <strong>Source LPO:</strong> ${lpoName} (${lpoId})<br>
            Sent via LPO.Plus Manual Review System
          </p>
        </div>
      </div>
    `;

    const taggedHtml = injectMetadataTag(htmlContent, { lpo_id: lpoId, type: 'territory_escalation' });

    const mailOptions = {
      from: '"LPO.Plus" <bookings@lpo.plus>',
      to: recipients.join(","),
      subject: `TERRITORY ESCALATION: ${companyData.company} (${lpoName || lpoId})`,
      html: taggedHtml,
    };

    console.log("[Territory Escalation] Sending via Nodemailer...");
    const info = await transporter.sendMail(mailOptions);
    console.log("Territory Escalation Email sent:", info.messageId);

    // Log to communications
    await logCommunication({
      from: "bookings@lpo.plus",
      to: recipients.join(","),
      subject: mailOptions.subject,
      body: taggedHtml,
      type: 'sent',
      metadata: {
        lpoId,
        companyName: companyData.company,
        type: 'territory_escalation'
      }
    });

    return { success: true, messageId: info.messageId };
  } catch (error: any) {
    console.error("[Territory Escalation] Error:", error);
    throw new HttpsError("internal", error.message);
  }
});


// Logic: cancelJob
export const cancelJob = onCall({
  secrets: [gmailAppPassword],
}, async (request) => {
  console.log("[Cancel Job] Function triggered");

  await validateActiveUser(request.auth);

  const { jobId, reason, notes, metadata } = request.data;
  console.log(`[Cancel Job] Data: jobId=${jobId}, reason=${reason}`);

  if (!jobId || !reason) {
    console.warn("[Cancel Job] Missing required fields");
    throw new HttpsError("invalid-argument", "jobId and reason are required.");
  }

  const db = getDB();

  try {
    // 1. Update Firestore
    const jobRef = db.collection('jobs').doc(jobId);
    const jobSnap = await jobRef.get();

    if (!jobSnap.exists) {
      // Check scheduled_jobs if not in jobs
      const schedRef = db.collection('scheduled_jobs').doc(jobId);
      const schedSnap = await schedRef.get();

      if (!schedSnap.exists) {
        throw new HttpsError("not-found", "Job not found in active jobs or schedules.");
      }

      const schedData = schedSnap.data();
      await assertLpoAccess(
        db,
        request.auth,
        schedData?.lpo_id,
        "You do not have permission to cancel this schedule."
      );

      await schedRef.update({
        status: 'cancelled',
        cancellationReason: reason,
        cancellationNotes: notes || "",
        cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
        cancelledBy: request.auth.token.email
      });
    } else {
      const jobData = jobSnap.data();
      await assertLpoAccess(
        db,
        request.auth,
        jobData?.lpo_id,
        "You do not have permission to cancel this job."
      );

      await jobRef.update({
        status: 'cancelled',
        cancellationReason: reason,
        cancellationNotes: notes || "",
        cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
        cancelledBy: request.auth.token.email
      });
    }

    // 2. Send Email
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: "bookings@lpo.plus",
        pass: gmailAppPassword.value(),
      },
    });

    const recipient = "dispatcher@mailplus.com.au";
    const userEmail = request.auth.token.email || "Unknown User";

    const mailOptions = {
      from: '"LPO.PLUS Bookings" <bookings@lpo.plus>',
      to: recipient,
      replyTo: "bookings@lpo.plus",
      subject: `JOB CANCELLATION: [Ref: ${jobId}] ${metadata?.companyName || 'Job'}`,
      html: `
        <div style="font-family: 'Fraunces', serif; color: #333; line-height: 1.6; max-width: 600px; margin: 0 auto; border: 1px solid #eee; border-radius: 12px; overflow: hidden;">
          <div style="background: #ff4757; color: white; padding: 20px; text-align: center;">
            <h1 style="margin: 0; font-size: 24px;">Job Cancellation Notice</h1>
          </div>
          <div style="padding: 30px;">
            <p>A job has been cancelled in the LPO.PLUS portal.</p>
            
            <div style="background: #f8f9fa; padding: 20px; border-radius: 8px; margin: 20px 0;">
              <table style="width: 100%; border-collapse: collapse;">
                <tr><td style="padding: 8px 0; color: #666; width: 140px;"><strong>Job Reference:</strong></td><td style="padding: 8px 0;">#${jobId}</td></tr>
                ${metadata?.companyName ? `<tr><td style="padding: 8px 0; color: #666;"><strong>Customer:</strong></td><td style="padding: 8px 0;">${metadata.companyName}</td></tr>` : ""}
                ${metadata?.serviceType ? `<tr><td style="padding: 8px 0; color: #666;"><strong>Service:</strong></td><td style="padding: 8px 0;">${metadata.serviceType}</td></tr>` : ""}
                ${metadata?.date ? `<tr><td style="padding: 8px 0; color: #666;"><strong>Date:</strong></td><td style="padding: 8px 0;">${metadata.date}</td></tr>` : ""}
                <tr><td style="padding: 8px 0; color: #666;"><strong>Cancelled By:</strong></td><td style="padding: 8px 0;">${userEmail}</td></tr>
              </table>
            </div>

            <div style="margin-top: 30px;">
              <h3 style="color: #ff4757; border-bottom: 2px solid #ff4757; padding-bottom: 8px; display: inline-block;">Cancellation Details</h3>
              <p><strong>Reason:</strong> ${reason}</p>
              ${notes ? `<p><strong>Notes:</strong></p><div style="background: #fffafa; padding: 15px; border-left: 4px solid #ff4757; font-style: italic;">${notes.replace(/\n/g, '<br>')}</div>` : ""}
            </div>

            <hr style="border: 0; border-top: 1px solid #eee; margin: 30px 0;">
            <p style="font-size: 14px; color: #666; text-align: center;">This is an automated notification from the LPO.PLUS portal.</p>
          </div>
        </div>
      `,
    };

    const taggedHtml = injectMetadataTag(mailOptions.html, {
      ...metadata,
      jobId,
      lpoId: metadata?.lpoId,
      customerId: metadata?.customerId
    });

    await transporter.sendMail({
      ...mailOptions,
      html: taggedHtml
    });

    // 3. Log to communications
    await logCommunication({
      from: "bookings@lpo.plus",
      to: recipient,
      subject: mailOptions.subject,
      body: taggedHtml,
      type: 'sent',
      metadata: {
        ...metadata,
        jobId,
        reason,
        type: 'cancellation'
      }
    });

    return { success: true };
  } catch (error: any) {
    console.error("Error in cancelJob:", error);
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("internal", error.message);
  }
});

// Admin User Management Logic
const SUPER_ADMIN_ID = "lwOQ8j5MSIdOiyR0VZ1zEvfpx7A3";

/**
 * Validates that the caller is authenticated and has an active users/{uid} document.
 */
const validateActiveUser = async (auth: any) => {
  if (!auth) {
    throw new HttpsError("unauthenticated", "Authentication required.");
  }

  const db = getDB();
  const userDoc = await db.collection("users").doc(auth.uid).get();
  if (!userDoc.exists) {
    if (auth.uid === SUPER_ADMIN_ID) {
      return { uid: auth.uid, role: "superadmin", lpo_id: "" };
    }
    throw new HttpsError("permission-denied", "User account is no longer active.");
  }

  const userData = userDoc.data() || {};
  if (userData.disabled === true || userData.status === "inactive" || userData.status === "disabled") {
    throw new HttpsError("permission-denied", "User account is inactive.");
  }

  return userData;
};

/**
 * Validates if the calling user is an admin or superadmin with an active users/{uid} doc.
 */
const validateAdmin = async (auth: any) => {
  const userData = await validateActiveUser(auth);

  if (
    auth.uid === SUPER_ADMIN_ID ||
    userData?.role === "admin" ||
    userData?.role === "superadmin"
  ) {
    return userData;
  }

  throw new HttpsError("permission-denied", "Only admins can perform this action.");
};

/**
 * Validates if the calling user is a superadmin with an active users/{uid} doc.
 */
const validateSuperAdmin = async (auth: any) => {
  const userData = await validateActiveUser(auth);

  if (auth.uid === SUPER_ADMIN_ID || userData?.role === "superadmin") {
    return userData;
  }

  throw new HttpsError("permission-denied", "Only superadmins can perform this action.");
};

/**
 * Loads users/{request.auth.uid} and requires admin/superadmin or userData.lpo_id === targetLpoId.
 */
const assertLpoAccess = async (
  db: FirebaseFirestore.Firestore,
  auth: { uid: string } | undefined,
  targetLpoId: string | undefined,
  permissionDeniedMessage = "You do not have permission to access this LPO resource."
) => {
  if (!auth) {
    throw new HttpsError("unauthenticated", "The function must be called while authenticated.");
  }

  if (auth.uid === SUPER_ADMIN_ID) return;

  const userDoc = await db.collection("users").doc(auth.uid).get();
  const userData = userDoc.data();
  const isAdminOrSuper =
    userData?.role === "admin" || userData?.role === "superadmin";
  const isSameLpo = Boolean(
    userData?.lpo_id && targetLpoId && userData.lpo_id === targetLpoId
  );

  if (!isAdminOrSuper && !isSameLpo) {
    throw new HttpsError("permission-denied", permissionDeniedMessage);
  }
};

// Logic: adminCreateUser
export const adminCreateUser = onCall({
  secrets: [gmailAppPassword],
}, async (request) => {
  await validateSuperAdmin(request.auth);

  const { email, password, role, lpo_id } = request.data;

  if (!email || !password || !role) {
    throw new HttpsError("invalid-argument", "Missing required fields (email, password, role).");
  }

  try {
    console.log(`[Admin] Creating user: ${email} with role: ${role}`);

    // 1. Create user in Firebase Auth
    const userRecord = await admin.auth().createUser({
      email,
      password,
      displayName: email.split('@')[0],
    });

    // 2. Create record in Firestore
    const db = getDB();
    await db.collection("users").doc(userRecord.uid).set({
      uid: userRecord.uid,
      email: email.toLowerCase(),
      role: role,
      lpo_id: (role === 'admin' || role === 'superadmin') ? '' : lpo_id,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      hasCompletedTour: false
    });

    // 3. Send Invitation Email
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: "bookings@lpo.plus",
        pass: gmailAppPassword.value(),
      },
    });

    const signInLink = "https://lpo.plus/signin";
    const mailOptions = {
      from: '"LPO.PLUS" <bookings@lpo.plus>',
      to: email,
      subject: "Welcome to LPO.PLUS - Your Account is Ready",
      html: `
        <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333; line-height: 1.6;">
          <div style="background-color: #1a3d33; padding: 40px; text-align: center; border-top-left-radius: 12px; border-top-right-radius: 12px;">
            <h1 style="color: #ffffff; margin: 0; font-weight: 300; letter-spacing: 2px;">LPO<span style="color: #EAF044; font-weight: bold;">.PLUS</span></h1>
          </div>
          <div style="padding: 40px; background: #ffffff; border: 1px solid #f0f0f0; border-bottom-left-radius: 12px; border-bottom-right-radius: 12px;">
            <h2 style="color: #1a3d33; margin-top: 0;">Welcome aboard!</h2>
            <p>Your account for the LPO.PLUS portal has been created. You can now sign in to manage your logistics operations.</p>
            
            <div style="margin: 30px 0; text-align: center;">
              <a href="${signInLink}" style="background-color: #1a3d33; color: #ffffff; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">SIGN IN TO PORTAL</a>
            </div>

            <p style="font-size: 14px; color: #666;"><strong>Note:</strong> If you would like to set your own secure password, simply click <strong>"Forgot Password"</strong> on the sign-in page and follow the instructions.</p>
            
            <hr style="border: 0; border-top: 1px solid #eee; margin: 30px 0;">
            <p style="font-size: 12px; color: #999; text-align: center;">
              &copy; ${new Date().getFullYear()} LPO.PLUS. All rights reserved.
            </p>
          </div>
        </div>
      `,
    };

    try {
      await transporter.sendMail(mailOptions);
      console.log(`[Admin] Invitation email sent to ${email}`);
    } catch (emailError) {
      console.error("[Admin] Failed to send invitation email:", emailError);
      // We don't throw here because the user is already created
    }

    return { success: true, uid: userRecord.uid };
  } catch (error: any) {
    console.error("[Admin Create User Error]:", error);
    throw new HttpsError("internal", error.message || "Failed to create user.");
  }
});

export const adminUpdateUser = onCall(async (request) => {
  await validateSuperAdmin(request.auth);

  const { uid, email } = request.data;

  if (!uid || !email) {
    throw new HttpsError("invalid-argument", "Missing required fields (uid, email).");
  }

  try {
    console.log(`[Admin] Updating user: ${uid} with new email: ${email}`);

    // 1. Update in Firebase Auth
    await admin.auth().updateUser(uid, {
      email: email,
    });

    // 2. Update in Firestore
    const db = getDB();
    await db.collection("users").doc(uid).update({
      email: email.toLowerCase(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return { success: true };
  } catch (error: any) {
    console.error("[Admin Update User Error]:", error);
    throw new HttpsError("internal", error.message || "Failed to update user.");
  }
});


// Logic: adminResetPassword
export const adminResetPassword = onCall(async (request) => {
  await validateSuperAdmin(request.auth);

  const { uid, newPassword } = request.data;

  if (!uid || !newPassword) {
    throw new HttpsError("invalid-argument", "Missing UID or new password.");
  }

  try {
    console.log(`[Admin] Resetting password for user UID: ${uid}`);

    await admin.auth().updateUser(uid, {
      password: newPassword
    });

    return { success: true };
  } catch (error: any) {
    console.error("[Admin Reset Password Error]:", error);
    throw new HttpsError("internal", error.message || "Failed to reset password.");
  }
});

// Logic: adminDeleteUser
export const adminDeleteUser = onCall(async (request) => {
  await validateAdmin(request.auth);

  const { uid } = request.data || {};

  if (!uid || typeof uid !== "string") {
    throw new HttpsError("invalid-argument", "Missing required field: uid.");
  }

  if (uid === request.auth?.uid) {
    throw new HttpsError("failed-precondition", "You cannot delete your own account.");
  }

  if (uid === SUPER_ADMIN_ID) {
    throw new HttpsError("permission-denied", "Cannot delete the superadmin account.");
  }

  try {
    console.log(`[Admin] Deleting user UID: ${uid}`);

    try {
      await admin.auth().revokeRefreshTokens(uid);
      await admin.auth().deleteUser(uid);
    } catch (authError: any) {
      if (authError?.code !== "auth/user-not-found") {
        throw authError;
      }
      console.warn(`[Admin] Auth user ${uid} not found; deleting Firestore user doc only.`);
    }

    const db = getDB();
    await db.collection("users").doc(uid).delete();

    return { success: true };
  } catch (error: any) {
    console.error("[Admin Delete User Error]:", error);
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("internal", error.message || "Failed to delete user.");
  }
});

// Logic: requestPasswordReset
export const requestPasswordReset = onCall({
  secrets: [gmailAppPassword],
}, async (request) => {
  const { email } = request.data;

  if (!email) {
    throw new HttpsError("invalid-argument", "The function must be called with an email address.");
  }

  try {
    // 1. Generate the reset link
    const actionCodeSettings = {
      // Use the origin if provided, otherwise fallback to production URL
      url: request.data.origin ? `${request.data.origin}/signin` : 'https://mp-lpo-connect.web.app/signin',
      handleCodeInApp: true,
    };

    console.log(`[Auth] Generating password reset link for: ${email}`);
    const link = await admin.auth().generatePasswordResetLink(email, actionCodeSettings);

    // 2. Prepare the custom email
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: "bookings@lpo.plus",
        pass: gmailAppPassword.value(),
      },
    });

    const mailOptions = {
      from: '"LPO.PLUS" <bookings@lpo.plus>',
      to: email,
      subject: "Reset your LPO.PLUS password",
      html: `
        <div style="font-family: 'Fraunces', serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #333;">
          <!-- Header -->
          <div style="background-color: #095c7b; padding: 40px 20px; text-align: center;">
            <h1 style="margin: 0; font-size: 32px; letter-spacing: 2px;">
              <span style="color: #ffffff;">LPO</span><span style="color: #EAF044;">.PLUS</span>
            </h1>
          </div>

          <!-- Body -->
          <div style="padding: 40px 30px; text-align: center;">
            <h2 style="color: #a5d6a7; font-size: 24px; margin-bottom: 20px;">Password Reset Request</h2>
            <p style="color: #cccccc; font-size: 16px; line-height: 1.6; margin-bottom: 30px;">
              We received a request to reset the password for your LPO.PLUS account. Click the button below to choose a new password.
            </p>
            
            <div style="margin: 40px 0;">
              <a href="${link}" style="background-color: #095c7b; color: #EAF044; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 16px; display: inline-block; border: 1px solid #EAF044;">
                RESET MY PASSWORD
              </a>
            </div>

            <div style="margin-top: 40px; color: #888888; font-size: 15px; line-height: 1.6;">
              <p>If you didn't request this, you can safely ignore this email. Your password will not change until you access the link above and create a new one.</p>
              <p style="margin-top: 20px; font-size: 14px; color: #666666;">This link will expire in 1 hour.</p>
            </div>
          </div>

          <!-- Footer -->
          <div style="background-color: #1c1c1e; padding: 30px 20px; text-align: center; border-top: 1px solid #333;">
            <p style="margin: 0; color: #999999; font-size: 14px; font-weight: bold;">
              LPO.PLUS | Premium Logistics Solutions
            </p>
            <p style="margin: 5px 0 20px 0; color: #666666; font-size: 13px;">
              Powered by MailPlus Australia
            </p>
            <p style="margin: 0; color: #444444; font-size: 12px;">
              © 2026 LPO.PLUS. All rights reserved.
            </p>
          </div>
        </div>
      `,
    };

    // 3. Send the email
    await transporter.sendMail(mailOptions);
    console.log(`[Auth] Custom password reset email sent to: ${email}`);

    return { success: true };
  } catch (error: any) {
    console.error("[Request Password Reset Error]:", error);
    // For security, don't reveal if user-not-found, but log it
    if (error.code === 'auth/user-not-found') {
      return { success: true };
    }
    throw new HttpsError("internal", error.message || "Failed to generate password reset link.");
  }
});

const processIncomingEmails = async () => {
  try {
    console.log("[IMAP Polling] Checking for new emails...");
    const config = {
      imap: {
        user: 'bookings@lpo.plus',
        password: gmailAppPassword.value(),
        host: 'imap.gmail.com',
        port: 993,
        tls: true,
        authTimeout: 5000,
        tlsOptions: { rejectUnauthorized: false }
      }
    };

    const connection: ImapSimple = await connect(config);
    await connection.openBox('INBOX');

    // Search for unread messages
    const searchCriteria = ['UNSEEN'];
    const fetchOptions = {
      bodies: ['HEADER', 'TEXT', ''],
      markSeen: true
    };

    const messages = await connection.search(searchCriteria, fetchOptions);
    console.log(`[IMAP Polling] Found ${messages.length} unread messages.`);

    for (const msg of messages) {
      const all = msg.parts.find(part => part.which === '');
      const id = msg.attributes.uid;

      if (all) {
        const parsed = await simpleParser(all.body);
        const html = parsed.html || parsed.textAsHtml || parsed.text || "";

        // Extract Metadata from hidden tag if it exists
        const metadataMatch = html.match(/<!-- LPO_CONNECT_METADATA: (.*?) -->/);
        let metadata = {};
        if (metadataMatch) {
          try {
            metadata = JSON.parse(metadataMatch[1]);
          } catch (e) {
            console.error("Failed to parse metadata", e);
          }
        }

        // Log to Communications
        await logCommunication({
          from: parsed.from?.text || "Unknown",
          to: 'bookings@lpo.plus',
          subject: parsed.subject || "No Subject",
          body: html,
          type: 'received',
          metadata: metadata,
          threadId: parsed.messageId || `imap_${id}`
        });

        console.log(`[IMAP Polling] Ingested email: ${parsed.subject}`);
      }
    }

    connection.end();
  } catch (error) {
    console.error("[IMAP Polling Error]:", error);
  }
};

// Logic: pollGmailInbox (Scheduled every 2 minutes to stay within limits)
export const pollGmailInbox = onSchedule({
  schedule: "*/2 * * * *", // Every 2 minutes
  timeZone: "Australia/Sydney",
  secrets: [gmailAppPassword],
}, async (event) => {
  await processIncomingEmails();
});

// Logic: ingestGmailEmail (Legacy/Fallback for Push)
export const ingestGmailEmail = onRequest({
  secrets: [gmailAppPassword],
  cors: true,
}, async (req, res) => {
  await processIncomingEmails();
  res.status(200).send("OK");
});

// Logic: syncRecentEmails (Manual trigger to pull last 50 messages)
export const syncRecentEmails = onCall({
  secrets: [gmailAppPassword],
}, async (request) => {
  await validateSuperAdmin(request.auth);

  try {
    const config = {
      imap: {
        user: 'bookings@lpo.plus',
        password: gmailAppPassword.value(),
        host: 'imap.gmail.com',
        port: 993,
        tls: true,
        authTimeout: 10000,
        tlsOptions: { rejectUnauthorized: false }
      }
    };

    const connection: ImapSimple = await connect(config);

    // 1. Sync Inbox
    await connection.openBox('INBOX');
    const inboxMessages = await connection.search(['ALL'], { bodies: ['HEADER', 'TEXT', ''], struct: true });
    const recentInbox = inboxMessages.slice(-50);

    for (const msg of recentInbox) {
      const all = msg.parts.find(part => part.which === '');
      if (all) {
        const parsed = await simpleParser(all.body);
        const html = parsed.html || parsed.textAsHtml || parsed.text || "";
        const metadataMatch = html.match(/<!-- LPO_CONNECT_METADATA: (.*?) -->/);
        let metadata = {};
        if (metadataMatch) { try { metadata = JSON.parse(metadataMatch[1]); } catch (e) { } }

        await logCommunication({
          from: parsed.from?.text || "Unknown",
          to: 'bookings@lpo.plus',
          subject: parsed.subject || "No Subject",
          body: html,
          type: 'received',
          metadata: metadata,
          threadId: parsed.messageId || `imap_in_${msg.attributes.uid}`,
          timestamp: parsed.date || new Date()
        });
      }
    }

    // 2. Sync Sent Mail
    try {
      await connection.openBox('[Gmail]/Sent Mail');
      const sentMessages = await connection.search(['ALL'], { bodies: ['HEADER', 'TEXT', ''], struct: true });
      const recentSent = sentMessages.slice(-50);

      for (const msg of recentSent) {
        const all = msg.parts.find(part => part.which === '');
        if (all) {
          const parsed = await simpleParser(all.body);
          const html = parsed.html || parsed.textAsHtml || parsed.text || "";
          const metadataMatch = html.match(/<!-- LPO_CONNECT_METADATA: (.*?) -->/);
          let metadata = {};
          if (metadataMatch) { try { metadata = JSON.parse(metadataMatch[1]); } catch (e) { } }

          await logCommunication({
            from: 'bookings@lpo.plus',
            to: Array.isArray(parsed.to) ? parsed.to.map(t => t.text).join(', ') : (parsed.to?.text || "Unknown"),
            subject: parsed.subject || "No Subject",
            body: html,
            type: 'sent',
            metadata: metadata,
            threadId: parsed.messageId || `imap_sent_${msg.attributes.uid}`,
            timestamp: parsed.date || new Date()
          });
        }
      }
    } catch (e) {
      console.warn("Could not access Sent Mail folder (might be named differently)", e);
    }

    connection.end();
    return { success: true };
  } catch (error: any) {
    console.error("[Manual Sync Error]:", error);
    throw new HttpsError("internal", error.message);
  }
});

// Logic: respondToCommunication (Reply/Forward from Dashboard)
export const respondToCommunication = onCall({
  secrets: [gmailAppPassword],
}, async (request) => {
  await validateActiveUser(request.auth);

  const { to, subject, body, metadata, threadId } = request.data;
  if (!to || !subject || !body) {
    throw new HttpsError("invalid-argument", "Missing required fields (to, subject, body).");
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: 'bookings@lpo.plus',
      pass: gmailAppPassword.value(),
    },
  });

  // Inject metadata for future tracking if it exists
  let enrichedBody = body;
  if (metadata) {
    enrichedBody += `\n\n<!-- LPO_CONNECT_METADATA: ${JSON.stringify(metadata)} -->`;
  }

  const mailOptions = {
    from: '"LPO Connect Support" <bookings@lpo.plus>',
    to,
    subject,
    html: enrichedBody,
    headers: {
      'In-Reply-To': threadId,
      'References': threadId
    }
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Dashboard Response] Email sent: ${info.messageId}`);

    // Log the sent email
    await logCommunication({
      from: 'bookings@lpo.plus',
      to,
      subject,
      body: enrichedBody,
      type: 'sent',
      metadata: metadata || {},
      threadId: threadId || info.messageId
    });

    return { success: true, messageId: info.messageId };
  } catch (error: any) {
    console.error("[Dashboard Response Error]:", error);
    throw new HttpsError("internal", error.message);
  }
});

// Logic: summarizeCommunication (AI Summarization)
export const summarizeCommunication = onCall({
  secrets: [geminiApiKey],
}, async (request) => {
  await validateActiveUser(request.auth);

  const { communicationId, text } = request.data;
  if (!text) throw new HttpsError("invalid-argument", "Text required.");

  console.log(`[AI Summary] Summarizing communication: ${communicationId}`);

  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${geminiApiKey.value()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [{ text: `Please provide a concise, professional summary of the following logistics email. Highlight the Job ID, Customer Name, and any urgent action items: \n\n ${text}` }]
        }]
      })
    });

    const result = await response.json() as any;
    const summary = result.candidates?.[0]?.content?.parts?.[0]?.text || "Failed to generate summary.";

    if (communicationId) {
      const db = getDB();
      await db.collection("communications").doc(communicationId).update({ aiSummary: summary });
    }

    return { summary };
  } catch (error: any) {
    console.error("[AI Summary Error]:", error);
    throw new HttpsError("internal", "Failed to generate summary.");
  }
});

// Logic: setupGmailWatch (Utility - Now disabled as we use Polling)
export const setupGmailWatch = onCall(async (request) => {
  await validateActiveUser(request.auth);
  return { success: true, message: "Polling is active. No manual watch setup required." };
});

/**
 * HELPER: Fetch Daily Job Data for Reports
 */
async function fetchDailyJobReportData(statuses: string[]) {
  const db = getDB();
  const sydneyTimeFormatter = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const parts = sydneyTimeFormatter.formatToParts(new Date());
  let year = '', month = '', day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    if (part.type === 'month') month = part.value;
    if (part.type === 'day') day = part.value;
  }
  const todayStr = `${year}-${month}-${day}`;

  console.log(`[Daily Report] Fetching jobs for ${todayStr} with statuses: ${statuses.join(', ')}`);

  const jobsSnapshot = await db.collection('jobs')
    .where('date', '==', todayStr)
    .where('status', 'in', statuses)
    .get();

  const allDocs: any[] = [...jobsSnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id, docSource: 'jobs' }))];

  // Also fetch from requests if pending is in statuses
  if (statuses.includes('pending')) {
    const requestsSnapshot = await db.collection('requests')
      .where('date', '==', todayStr)
      .where('status', '==', 'pending')
      .get();
    allDocs.push(...requestsSnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id, docSource: 'requests' })));
  }

  const jobsData = [];
  const lpoCache: { [key: string]: string } = {};
  const customerCache: { [key: string]: any } = {};

  for (const data of allDocs) {
    let lpoName = data.lpo_name;

    if (!lpoName && data.lpo_id) {
      if (lpoCache[data.lpo_id]) {
        lpoName = lpoCache[data.lpo_id];
      } else {
        const lpoDoc = await db.collection('lpo').doc(data.lpo_id).get();
        lpoName = lpoDoc.data()?.name || "Unknown LPO";
        lpoCache[data.lpo_id] = lpoName;
      }
    }

    let franchisee = data.customer?.franchiseeText;
    if (!franchisee || franchisee === "N/A") {
      const lpoId = data.lpo_id;
      const cid = data.netsuiteCustomerId || data.customer?.netsuiteId || data.customerId;
      
      if (lpoId && cid) {
        const cacheKey = `${lpoId}_${cid}`;
        if (customerCache[cacheKey]) {
          franchisee = customerCache[cacheKey].franchiseeText;
        } else {
          try {
            const cidStr = cid.toString();
            const cidNum = parseInt(cidStr);
            const custQuery = db.collection("lpo").doc(lpoId).collection("customers");
            
            let custSnap = await custQuery.where("companyId", "in", [cidStr, cidNum]).limit(1).get();
            if (custSnap.empty) {
              custSnap = await custQuery.where("customerInternalId", "in", [cidStr, cidNum]).limit(1).get();
            }

            if (!custSnap.empty) {
              const custData = custSnap.docs[0].data();
              franchisee = custData.franchiseeText;
              customerCache[cacheKey] = custData;
            }
          } catch (e) {
            console.error(`[Daily Report] Error fetching customer ${cid} for LPO ${lpoId}:`, e);
          }
        }
      }
    }

    jobsData.push({
      id: data.id,
      lpoName: lpoName || "N/A",
      customerName: data.customer?.company || data.customer?.companyName || "Unknown Customer",
      franchisee: franchisee || "N/A",
      status: data.status,
      service: data.service,
      lpoId: data.lpo_id
    });
  }

  // Sort by LPO Name then Customer Name
  jobsData.sort((a, b) => {
    if (a.lpoName !== b.lpoName) return a.lpoName.localeCompare(b.lpoName);
    return a.customerName.localeCompare(b.customerName);
  });

  return { todayStr, jobs: jobsData };
}

/**
 * DAILY REPORT: 12:15 PM Sydney Time (Weekdays)
 * Shows all jobs still in "Awaiting Driver" status.
 */
export const sendAwaitingDriverJobsReport = onSchedule({
  schedule: "15 12 * * 1-5",
  timeZone: "Australia/Sydney",
  secrets: [gmailAppPassword],
}, async (event) => {
  const { todayStr, jobs } = await fetchDailyJobReportData(['awaiting-driver', 'pending']);

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: "bookings@lpo.plus",
      pass: gmailAppPassword.value(),
    },
  });

  const reportDate = new Date().toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const recipient = "dispatcher@mailplus.com.au";

  let jobRows = "";
  jobs.forEach(job => {
    jobRows += `
      <tr>
        <td style="padding: 12px; border-bottom: 1px solid #eee;">${job.lpoName}</td>
        <td style="padding: 12px; border-bottom: 1px solid #eee;"><strong>${job.customerName}</strong></td>
        <td style="padding: 12px; border-bottom: 1px solid #eee;">${job.franchisee}</td>
        <td style="padding: 12px; border-bottom: 1px solid #eee; font-family: monospace; color: #666;">#${job.id.substring(0, 8).toUpperCase()}</td>
      </tr>
    `;
  });

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        .container { font-family: 'Fraunces', serif; max-width: 700px; margin: 0 auto; color: #333; }
        .header { background-color: #095c7b; padding: 30px; border-radius: 12px 12px 0 0; text-align: center; }
        .header h1 { color: #ffffff; margin: 0; font-size: 24px; font-weight: 300; }
        .header span { color: #EAF044; font-weight: bold; }
        .alert-bar { background-color: #fffbeb; border-left: 4px solid #EAF044; padding: 20px; margin: 20px 0; }
        .stats { display: flex; gap: 20px; margin-bottom: 30px; }
        .stat-box { background: #f8f9fa; padding: 15px; border-radius: 8px; flex: 1; text-align: center; border: 1px solid #eee; }
        .stat-value { font-size: 24px; font-weight: bold; color: #095c7b; }
        .stat-label { font-size: 12px; color: #666; text-transform: uppercase; }
        table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 14px; }
        th { text-align: left; background: #f4f7f8; padding: 12px; color: #095c7b; font-weight: bold; }
        .footer { padding: 30px; text-align: center; font-size: 12px; color: #999; background: #f4f7f8; border-radius: 0 0 12px 12px; margin-top: 30px; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1>LPO<span>.PLUS</span> | Daily Manifest Alert</h1>
        </div>
        <div class="alert-bar">
          <p style="margin: 0; color: #854d0e;"><strong>Action Required:</strong> The following jobs are still in <strong>Pending</strong> or <strong>Awaiting Driver</strong> status for today. This means they have not yet been accepted by an operator or confirmed.</p>
        </div>
        <div class="stats">
          <div class="stat-box">
            <div class="stat-value">${jobs.length}</div>
            <div class="stat-label">Pending Acceptance</div>
          </div>
          <div class="stat-box">
            <div class="stat-value">${reportDate}</div>
            <div class="stat-label">Report Date</div>
          </div>
        </div>
        ${jobs.length > 0 ? `
          <table>
            <thead>
              <tr>
                <th>LPO</th>
                <th>Customer</th>
                <th>Franchisee</th>
                <th>Job Reference</th>
              </tr>
            </thead>
            <tbody>
              ${jobRows}
            </tbody>
          </table>
        ` : `<p style="text-align: center; padding: 40px; background: #fdfdfd; border: 1px dashed #ccc; border-radius: 8px;">All jobs for today have been accepted.</p>`}
        <div style="text-align: center; margin-top: 30px;">
          <a href="https://lpo.plus/dashboard" style="background: #095c7b; color: white; padding: 12px 25px; text-decoration: none; border-radius: 6px; font-weight: bold;">VIEW JOB MANAGER</a>
        </div>
        <div class="footer">
          <p>This is an automated system notification from LPO.PLUS</p>
          <p>&copy; ${new Date().getFullYear()} LPO.PLUS | Premium Logistics Solutions</p>
        </div>
      </div>
    </body>
    </html>
  `;

  const metadata = {
    type: 'daily_report_awaiting_driver',
    date: todayStr,
    jobCount: jobs.length
  };

  const taggedHtml = injectMetadataTag(html, metadata);

  const mailOptions = {
    from: '"LPO.PLUS Manifest" <bookings@lpo.plus>',
    to: recipient,
    subject: `[Action Required] Daily Manifest: Awaiting Driver Jobs (${todayStr})`,
    html: taggedHtml,
  };

  try {
    await transporter.sendMail(mailOptions);
    console.log(`[Daily Report] Scheduled jobs report sent to ${recipient}`);

    // Log to communications
    await logCommunication({
      from: "bookings@lpo.plus",
      to: recipient,
      subject: mailOptions.subject,
      body: taggedHtml,
      type: 'sent',
      metadata: metadata
    });
  } catch (error) {
    console.error("[Daily Report Error] Failed to send scheduled jobs report:", error);
  }
});

/**
 * DAILY REPORT: 4:30 PM Sydney Time (Weekdays)
 * Shows all jobs in "Accepted" or "In-Progress" status.
 */
export const sendInProgressJobsReport = onSchedule({
  schedule: "30 16 * * 1-5",
  timeZone: "Australia/Sydney",
  secrets: [gmailAppPassword],
}, async (event) => {
  const { todayStr, jobs } = await fetchDailyJobReportData(['accepted', 'in-progress']);

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: "bookings@lpo.plus",
      pass: gmailAppPassword.value(),
    },
  });

  const reportDate = new Date().toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const recipient = "dispatcher@mailplus.com.au";

  let jobRows = "";
  jobs.forEach(job => {
    const statusPill = `<span style="background: ${job.status === 'in-progress' ? '#e0f2fe' : '#f0fdf4'}; color: ${job.status === 'in-progress' ? '#0369a1' : '#15803d'}; padding: 2px 8px; border-radius: 12px; font-size: 11px; text-transform: uppercase; font-weight: bold;">${job.status}</span>`;
    jobRows += `
      <tr>
        <td style="padding: 12px; border-bottom: 1px solid #eee;">${job.lpoName}</td>
        <td style="padding: 12px; border-bottom: 1px solid #eee;"><strong>${job.customerName}</strong></td>
        <td style="padding: 12px; border-bottom: 1px solid #eee;">${statusPill}</td>
        <td style="padding: 12px; border-bottom: 1px solid #eee; font-family: monospace; color: #666;">#${job.id.substring(0, 8).toUpperCase()}</td>
      </tr>
    `;
  });

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        .container { font-family: 'Fraunces', serif; max-width: 700px; margin: 0 auto; color: #333; }
        .header { background-color: #1A3D33; padding: 30px; border-radius: 12px 12px 0 0; text-align: center; }
        .header h1 { color: #ffffff; margin: 0; font-size: 24px; font-weight: 300; }
        .header span { color: #EAF044; font-weight: bold; }
        .info-bar { background-color: #f0f9ff; border-left: 4px solid #0ea5e9; padding: 20px; margin: 20px 0; }
        .stats { display: flex; gap: 20px; margin-bottom: 30px; }
        .stat-box { background: #f8f9fa; padding: 15px; border-radius: 8px; flex: 1; text-align: center; border: 1px solid #eee; }
        .stat-value { font-size: 24px; font-weight: bold; color: #1A3D33; }
        .stat-label { font-size: 12px; color: #666; text-transform: uppercase; }
        table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 14px; }
        th { text-align: left; background: #f4f7f8; padding: 12px; color: #1A3D33; font-weight: bold; }
        .footer { padding: 30px; text-align: center; font-size: 12px; color: #999; background: #f4f7f8; border-radius: 0 0 12px 12px; margin-top: 30px; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1>LPO<span>.PLUS</span> | Daily Progress Report</h1>
        </div>
        <div class="info-bar">
          <p style="margin: 0; color: #0369a1;"><strong>End of Day Update:</strong> Summary of jobs currently being performed or accepted for today.</p>
        </div>
        <div class="stats">
          <div class="stat-box">
            <div class="stat-value">${jobs.length}</div>
            <div class="stat-label">Active Jobs</div>
          </div>
          <div class="stat-box">
            <div class="stat-value">${reportDate}</div>
            <div class="stat-label">Report Date</div>
          </div>
        </div>
        ${jobs.length > 0 ? `
          <table>
            <thead>
              <tr>
                <th>LPO</th>
                <th>Customer</th>
                <th>Status</th>
                <th>Job Reference</th>
              </tr>
            </thead>
            <tbody>
              ${jobRows}
            </tbody>
          </table>
        ` : `<p style="text-align: center; padding: 40px; background: #fdfdfd; border: 1px dashed #ccc; border-radius: 8px;">No active jobs remaining for today.</p>`}
        <div style="text-align: center; margin-top: 30px;">
          <a href="https://lpo.plus/dashboard" style="background: #1A3D33; color: white; padding: 12px 25px; text-decoration: none; border-radius: 6px; font-weight: bold;">VIEW JOB MANAGER</a>
        </div>
        <div class="footer">
          <p>This is an automated system notification from LPO.PLUS</p>
          <p>&copy; ${new Date().getFullYear()} LPO.PLUS | Premium Logistics Solutions</p>
        </div>
      </div>
    </body>
    </html>
  `;

  const metadata = {
    type: 'daily_report_in_progress',
    date: todayStr,
    jobCount: jobs.length
  };

  const taggedHtml = injectMetadataTag(html, metadata);

  const mailOptions = {
    from: '"LPO.PLUS Manifest" <bookings@lpo.plus>',
    to: recipient,
    subject: `Daily Manifest Update: Active Jobs (${todayStr})`,
    html: taggedHtml,
  };

  try {
    await transporter.sendMail(mailOptions);
    console.log(`[Daily Report] In-progress report sent to ${recipient}`);

    // Log to communications
    await logCommunication({
      from: "bookings@lpo.plus",
      to: recipient,
      subject: mailOptions.subject,
      body: taggedHtml,
      type: 'sent',
      metadata: metadata
    });
  } catch (error) {
    console.error("[Daily Report Error] Failed to send in-progress report:", error);
  }
});

/**
 * DAILY PERFORMANCE REPORT: 6:00 AM Sydney Time (Daily)
 * Summarizes the previous day's performance for each LPO.
 */
export const sendDailyPerformanceReport = onSchedule({
  schedule: "0 6 * * *",
  timeZone: "Australia/Sydney",
  secrets: [gmailAppPassword],
}, async (event) => {
  const db = getDB();

  // 1. Calculate Yesterday in Sydney
  const sydneyTimeFormatter = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    year: 'numeric', month: '2-digit', day: '2-digit'
  });

  const now = new Date();
  const parts = sydneyTimeFormatter.formatToParts(now);
  let y = '', m = '', d = '';
  for (const part of parts) {
    if (part.type === 'year') y = part.value;
    if (part.type === 'month') m = part.value;
    if (part.type === 'day') d = part.value;
  }

  const todayInSydney = new Date(`${y}-${m}-${d}T00:00:00`);
  const yesterdayDate = new Date(todayInSydney);
  yesterdayDate.setDate(todayInSydney.getDate() - 1);

  const yParts = sydneyTimeFormatter.formatToParts(yesterdayDate);
  let yy = '', mm = '', dd = '';
  for (const part of yParts) {
    if (part.type === 'year') yy = part.value;
    if (part.type === 'month') mm = part.value;
    if (part.type === 'day') dd = part.value;
  }
  const yesterdayStr = `${yy}-${mm}-${dd}`;
  const displayDate = yesterdayDate.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  console.log(`[Performance Report] Generating for ${yesterdayStr}`);

  // 2. Fetch all jobs for yesterday
  const jobsSnapshot = await db.collection('jobs').where('date', '==', yesterdayStr).get();
  const jobsByLpo: { [key: string]: any[] } = {};

  jobsSnapshot.forEach(doc => {
    const data = doc.data();
    const lpoId = data.lpo_id;
    if (!lpoId) return;
    if (!jobsByLpo[lpoId]) jobsByLpo[lpoId] = [];
    jobsByLpo[lpoId].push({ id: doc.id, ...data });
  });

  // 3. Fetch all users to know who to notify
  const usersSnapshot = await db.collection('users').get();
  const usersByLpo: { [key: string]: string[] } = {};

  usersSnapshot.forEach(doc => {
    const data = doc.data();
    const lpoId = data.lpo_id;
    const email = data.email;
    if (lpoId && email) {
      if (!usersByLpo[lpoId]) usersByLpo[lpoId] = [];
      usersByLpo[lpoId].push(email);
    }
  });

  // 4. Fetch LPO names for better reporting
  const lpoSnapshot = await db.collection('lpo').get();
  const lpoNames: { [key: string]: string } = {};
  lpoSnapshot.forEach(doc => {
    lpoNames[doc.id] = doc.data()?.name || "Unknown LPO";
  });

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: "bookings@lpo.plus",
      pass: gmailAppPassword.value(),
    },
  });

  const headOfficeCC = ["dispatcher@mailplus.com.au", "michael.mcdaid@mailplus.com.au", "kerry.oneill@mailplus.com.au"];

  // 5. Generate and Send Reports
  for (const lpoId in usersByLpo) {
    const recipientList = usersByLpo[lpoId];
    const lpoJobs = jobsByLpo[lpoId] || [];
    const lpoName = lpoNames[lpoId] || "Your LPO";

    if (recipientList.length === 0 || lpoJobs.length === 0) continue;

    // Calculate Summary Stats
    const stats = {
      completed: lpoJobs.filter(j => j.status === 'completed').length,
      cancelled: lpoJobs.filter(j => j.status === 'cancelled').length,
      scheduled: lpoJobs.filter(j => j.status === 'awaiting-driver').length,
      inProgress: lpoJobs.filter(j => j.status === 'in-progress').length,
    };

    let detailRows = "";
    lpoJobs.forEach(j => {
      const statusColor = j.status === 'completed' ? '#15803d' : (j.status === 'cancelled' ? '#dc2626' : '#92400e');
      detailRows += `
        <tr>
          <td style="padding: 10px; border-bottom: 1px solid #eee;">${j.customer?.company || 'Unknown'}</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; text-transform: capitalize;">${j.service?.replace(/-/g, ' ')}</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; color: ${statusColor}; font-weight: bold;">${j.status.toUpperCase()}</td>
          <td style="padding: 10px; border-bottom: 1px solid #eee; font-family: monospace;">#${j.id.substring(0, 8).toUpperCase()}</td>
        </tr>
      `;
    });

    const html = `
      <div style="font-family: 'Fraunces', serif; max-width: 700px; margin: 0 auto; color: #333;">
        <div style="background-color: #1A3D33; padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
          <h1 style="color: white; margin: 0; font-size: 24px;">LPO.PLUS | Performance Summary</h1>
          <p style="color: #EAF044; margin: 5px 0 0 0; font-weight: bold;">${lpoName}</p>
        </div>
        
        <div style="padding: 30px; background: white; border: 1px solid #eee;">
          <h2 style="margin-top: 0; color: #1A3D33; font-size: 18px;">Performance Review: ${displayDate}</h2>
          
          <div style="display: flex; gap: 10px; margin: 20px 0;">
            <div style="flex: 1; background: #f0fdf4; padding: 15px; border-radius: 8px; border: 1px solid #dcfce7; text-align: center;">
              <div style="font-size: 20px; font-weight: bold; color: #15803d;">${stats.completed}</div>
              <div style="font-size: 11px; color: #15803d; text-transform: uppercase;">Completed</div>
            </div>
            <div style="flex: 1; background: #fef2f2; padding: 15px; border-radius: 8px; border: 1px solid #fee2e2; text-align: center;">
              <div style="font-size: 20px; font-weight: bold; color: #dc2626;">${stats.cancelled}</div>
              <div style="font-size: 11px; color: #dc2626; text-transform: uppercase;">Cancelled</div>
            </div>
            <div style="flex: 1; background: #fffbeb; padding: 15px; border-radius: 8px; border: 1px solid #fef3c7; text-align: center;">
              <div style="font-size: 20px; font-weight: bold; color: #92400e;">${stats.scheduled + stats.inProgress}</div>
              <div style="font-size: 11px; color: #92400e; text-transform: uppercase;">Unfinished</div>
            </div>
          </div>

          <h3 style="font-size: 14px; color: #666; text-transform: uppercase; margin-top: 30px; border-bottom: 2px solid #EAF044; padding-bottom: 5px;">Daily Activity Log</h3>
          <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 10px;">
            <thead style="background: #f8fafb;">
              <tr>
                <th style="text-align: left; padding: 10px;">Customer</th>
                <th style="text-align: left; padding: 10px;">Service</th>
                <th style="text-align: left; padding: 10px;">Status</th>
                <th style="text-align: left; padding: 10px;">Ref</th>
              </tr>
            </thead>
            <tbody>
              ${detailRows || '<tr><td colspan="4" style="padding: 30px; text-align: center; color: #999;">No jobs recorded for this period.</td></tr>'}
            </tbody>
          </table>
          
          <div style="text-align: center; margin-top: 40px;">
            <a href="https://lpo.plus/dashboard" style="background: #1A3D33; color: white; padding: 12px 30px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">GO TO JOB MANAGER</a>
          </div>
        </div>

        <div style="padding: 30px; text-align: center; font-size: 12px; color: #999; background: #f4f7f8; border-radius: 0 0 12px 12px;">
          <p>This report was automatically generated by LPO.PLUS for ${lpoName} users.</p>
          <p>&copy; ${new Date().getFullYear()} LPO.PLUS | Premium Logistics Solutions</p>
        </div>
      </div>
    `;

    const metadata = {
      type: 'daily_performance_report',
      lpoId: lpoId,
      lpoName: lpoName,
      date: yesterdayStr,
      stats: stats
    };

    const taggedHtml = injectMetadataTag(html, metadata);

    const mailOptions = {
      from: '"LPO.PLUS Reports" <bookings@lpo.plus>',
      to: recipientList.join(","),
      cc: headOfficeCC.join(","),
      subject: `Daily Performance Report: ${lpoName} (${yesterdayStr})`,
      html: taggedHtml,
    };

    try {
      await transporter.sendMail(mailOptions);
      console.log(`[Performance Report] Sent to ${lpoName} (${recipientList.length} users)`);

      // Log to communications
      await logCommunication({
        from: "bookings@lpo.plus",
        to: recipientList.join(","),
        subject: mailOptions.subject,
        body: taggedHtml,
        type: 'sent',
        metadata: metadata
      });
    } catch (error) {
      console.error(`[Performance Report Error] Failed for ${lpoName}:`, error);
    }
  }
});

/**
 * SEND SCHEDULE NOTIFICATION: Automated email to franchisee when recurring service is changed.
 */
export const sendScheduleNotification = onCall({
  secrets: [gmailAppPassword],
}, async (request) => {
  await validateActiveUser(request.auth);

  const { type, scheduleId, date, newFrequency, notes } = request.data;
  const trimmedNotes = typeof notes === "string" ? notes.trim() : "";
  if (!type || !scheduleId) {
    throw new HttpsError("invalid-argument", "Type and scheduleId are required.");
  }

  console.log(`[Schedule Notification] Triggered for ${scheduleId}, type: ${type}`);

  const db = getDB();
  const scheduleDoc = await db.collection("scheduled_jobs").doc(scheduleId).get();
  if (!scheduleDoc.exists) {
    throw new HttpsError("not-found", "Schedule not found.");
  }

  const scheduleData = scheduleDoc.data();
  const lpoId = scheduleData?.lpo_id ? String(scheduleData.lpo_id).trim() : "";

  await assertLpoAccess(
    db,
    request.auth,
    lpoId,
    "You do not have permission to send notifications for this schedule."
  );
  // Fallback chain for customer ID
  const rawCustomerId = scheduleData?.customerId || scheduleData?.customer?.id || scheduleData?.netsuiteCustomerId || scheduleData?.customer?.netsuiteId;
  const customerId = rawCustomerId !== undefined && rawCustomerId !== null ? String(rawCustomerId).trim() : "";
  const scheduleCompanyName = scheduleData?.customer?.company || scheduleData?.customer?.companyName || "";

  if (!lpoId || (!customerId && !scheduleCompanyName)) {
    console.warn(`LPO ID or Customer identifier missing for schedule ${scheduleId}`);
    return { success: false, message: "Missing metadata (LPO/Customer ID)" };
  }

  // Fetch customer to get linkedZeeDetails
  let customerData: any = null;
  try {
    const customersRef = db.collection("lpo").doc(lpoId).collection("customers");

    if (customerId) {
      const customerDoc = await customersRef.doc(customerId).get();
      if (customerDoc.exists) {
        customerData = customerDoc.data();
      } else {
        const cidNum = Number(customerId);
        const idCandidates = !isNaN(cidNum) ? [customerId, cidNum] : [customerId];

        // Try searching by companyId or customerInternalId if doc ID mismatch
        let custSnap = await customersRef.where("companyId", "in", idCandidates).limit(1).get();
        if (custSnap.empty) {
          custSnap = await customersRef.where("customerInternalId", "in", idCandidates).limit(1).get();
        }
        if (!custSnap.empty) {
          customerData = custSnap.docs[0].data();
        }
      }
    }

    // Fallback: match by companyName if still not found
    if (!customerData && scheduleCompanyName) {
      let custSnap = await customersRef.where("companyName", "==", scheduleCompanyName).limit(1).get();
      if (custSnap.empty) {
        custSnap = await customersRef.where("company_name", "==", scheduleCompanyName).limit(1).get();
      }
      if (!custSnap.empty) {
        customerData = custSnap.docs[0].data();
      }
    }
  } catch (err) {
    console.error("Error fetching customer for notification:", err);
  }

  // Fetch LPO Name
  let lpoName = "An operator";
  try {
    const lpoDoc = await db.collection("lpo").doc(lpoId).get();
    if (lpoDoc.exists) {
      lpoName = lpoDoc.data()?.name || "An operator";
    }
  } catch (err) {
    console.error("Error fetching LPO for notification:", err);
  }

  const rawZeeDetails = customerData?.linkedZeeDetails;
  const zeeEntries: string[] = Array.isArray(rawZeeDetails)
    ? rawZeeDetails.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : typeof rawZeeDetails === "string" && rawZeeDetails.trim().length > 0
      ? [rawZeeDetails]
      : [];

  const zeeNames: string[] = [];
  const zeeEmails: string[] = [];
  for (const entry of zeeEntries) {
    const [name, email] = entry.split(",").map((s: string) => s.trim());
    if (name) zeeNames.push(name);
    if (email) zeeEmails.push(email);
  }
  const zeeName = [...new Set(zeeNames)].join(", ");
  const uniqueZeeEmails = [...new Set(zeeEmails)];
  
  if (uniqueZeeEmails.length === 0) {
    console.warn(`No franchisee email found for customer ${customerId || scheduleCompanyName}. Will fallback to dispatcher only.`);
  }

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: "bookings@lpo.plus",
      pass: gmailAppPassword.value(),
    },
  });

  const companyName = customerData?.companyName || scheduleData?.customer?.company || "Unknown Customer";
  
  let subject = "";
  let actionText = "";

  switch (type) {
    case 'skip':
      subject = `RECURRING SERVICE SKIPPED: ${companyName} (${date})`;
      actionText = `skipped a day in the recurring service`;
      break;
    case 'unskip':
      subject = `RECURRING SERVICE UNSKIPPED: ${companyName} (${date})`;
      actionText = `unskipped a day in the recurring service`;
      break;
    case 'stop':
      subject = `RECURRING SERVICE STOPPED: ${companyName}`;
      actionText = `stopped all future visits in the recurring service`;
      break;
    case 'frequency_change':
      subject = `SERVICE FREQUENCY UPDATED: ${companyName}`;
      const freqList = Array.isArray(newFrequency) ? newFrequency.join(', ') : 'N/A';
      actionText = `updated the service frequency to: ${freqList}`;
      break;
    default:
      throw new HttpsError("invalid-argument", "Invalid notification type.");
  }

  const escapeHtml = (value: string) =>
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const formattedNotesHtml = trimmedNotes
    ? `<p style="margin: 10px 0 0 0;"><strong>Notes:</strong><br />${escapeHtml(trimmedNotes).replace(/\r?\n/g, "<br />")}</p>`
    : "";

  const html = `
    <div style="font-family: sans-serif; line-height: 1.6; color: #333; max-width: 600px; border: 1px solid #f0f0f0; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 15px rgba(0,0,0,0.05);">
      <div style="background-color: #095c7b; padding: 30px; text-align: center;">
        <h1 style="color: #ffffff; margin: 0; font-size: 22px; font-weight: 300;">LPO<span style="color: #EAF044; font-weight: bold;">.PLUS</span></h1>
      </div>
      <div style="padding: 30px;">
        <p style="font-size: 16px;">Hello ${zeeName || 'Franchisee'},</p>
        <p>This is an automated notification regarding the recurring service for <strong>${companyName}</strong>.</p>
        
        <div style="background: #f8fafb; padding: 20px; border-radius: 8px; border-left: 4px solid #EAF044; margin: 25px 0;">
          <p style="margin: 0; font-weight: 500;">${lpoName} has <strong>${actionText}</strong>.</p>
          ${date ? `<p style="margin: 10px 0 0 0;"><strong>Affected Date:</strong> ${date}</p>` : ''}
          ${formattedNotesHtml}
        </div>

        <p style="font-size: 14px; color: #666; margin-top: 30px;">If you have any questions, please contact the LPO dispatch team.</p>
      </div>
      <div style="background-color: #f4f7f8; padding: 20px; text-align: center; font-size: 12px; color: #999;">
        <p><strong>System Metadata:</strong> LPO ID: ${lpoId} | Customer ID: ${customerId}</p>
        <p style="margin-top: 10px;">&copy; ${new Date().getFullYear()} LPO.PLUS | Powered by MailPlus</p>
      </div>
    </div>
  `;

  const metadata = {
    lpoId,
    customerId,
    scheduleId,
    type: `schedule_${type}`,
    companyName,
    ...(trimmedNotes ? { notes: trimmedNotes } : {}),
  };

  const taggedHtml = injectMetadataTag(html, metadata);

  const recipients = ["dispatcher@mailplus.com.au"];
  if (uniqueZeeEmails.length > 0) {
    recipients.unshift(...uniqueZeeEmails); // Primary recipient is the franchisee
  }

  const mailOptions = {
    from: '"LPO.PLUS Notifications" <bookings@lpo.plus>',
    to: recipients.join(','),
    cc: "dispatcher@mailplus.com.au", // Ensure dispatcher is always on CC/To
    subject: subject,
    html: taggedHtml,
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`[Schedule Notification] Email sent. ID: ${info.messageId}`);

    await logCommunication({
      from: "bookings@lpo.plus",
      to: mailOptions.to,
      subject: mailOptions.subject,
      body: taggedHtml,
      type: 'sent',
      metadata: metadata
    });
    
    return { success: true, messageId: info.messageId };
  } catch (error: any) {
    console.error(`[Schedule Notification Error]`, error);
    return { success: false, error: error.message };
  }
});

/**
 * TEST TRIGGER: Manually trigger reports for verification.
 * Visit: .../testReports?type=scheduled|progress|performance
 */
export const testReports = onRequest({
  secrets: [gmailAppPassword],
  cors: true,
}, async (req, res) => {
  const { type } = req.query;

  try {
    if (type === 'awaiting-driver' || type === 'scheduled') {
      // @ts-ignore - Triggering the internal handler
      await sendAwaitingDriverJobsReport({});
      res.send("Awaiting Driver Jobs Report triggered. Check dispatcher@mailplus.com.au");
    } else if (type === 'progress') {
      // @ts-ignore - Triggering the internal handler
      await sendInProgressJobsReport({});
      res.send("In-Progress Jobs Report triggered. Check dispatcher@mailplus.com.au");
    } else if (type === 'performance') {
      // @ts-ignore - Triggering the internal handler
      await sendDailyPerformanceReport({});
      res.send("Daily Performance Report triggered. Check LPO user emails and CC list.");
    } else {
      res.status(400).send("Provide ?type=scheduled, ?type=progress, or ?type=performance");
    }
  } catch (error: any) {
    res.status(500).send(`Error triggering report: ${error.message}`);
  }
});

/**
 * API to check if an LPO exists in the database and is active.
 * Exposes a public API endpoint called from the ProspectPlus application.
 */
export const checkLpoStatus = onRequest({ cors: true }, async (req, res) => {
  const id = req.query.id as string || req.body.id as string;
  if (!id) {
    res.status(400).json({ success: false, error: "Missing LPO ID" });
    return;
  }

  try {
    const db = getDB();
    const docRef = db.collection("lpo").doc(id);
    const docSnap = await docRef.get();

    if (!docSnap.exists) {
      res.json({ success: true, name: null, isActive: false });
      return;
    }

    const fields = docSnap.data() || {};
    const name = fields.name || null;
    const isActive = true;

    res.json({ success: true, name, isActive });
  } catch (error: any) {
    console.error("Error checking LPO status:", error);
    res.status(500).json({ success: false, error: error.message });
  }
});

type CrmServiceDay = "Mon" | "Tue" | "Wed" | "Thu" | "Fri";

interface CrmServiceSelection {
  id?: string;
  name: string;
  frequency: CrmServiceDay[] | "Adhoc";
  rate: number;
  startDate?: string;
}

const VALID_CRM_DAYS: CrmServiceDay[] = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const CRM_DAY_MAP: Record<string, CrmServiceDay> = {
  mon: "Mon",
  monday: "Mon",
  m: "Mon",
  tue: "Tue",
  tues: "Tue",
  tuesday: "Tue",
  t: "Tue",
  wed: "Wed",
  wednesday: "Wed",
  w: "Wed",
  thu: "Thu",
  thur: "Thu",
  thurs: "Thu",
  thursday: "Thu",
  th: "Thu",
  fri: "Fri",
  friday: "Fri",
  f: "Fri",
};

function normalizeCrmFrequency(
  jobType: string,
  frequency?: string[]
): CrmServiceDay[] | "Adhoc" {
  if (jobType !== "scheduled" || !Array.isArray(frequency) || frequency.length === 0) {
    return "Adhoc";
  }
  const normalized: CrmServiceDay[] = [];
  for (const raw of frequency) {
    const key = String(raw || "").trim().toLowerCase();
    const mapped = CRM_DAY_MAP[key];
    if (mapped && VALID_CRM_DAYS.includes(mapped) && !normalized.includes(mapped)) {
      normalized.push(mapped);
    }
  }
  return normalized.length > 0 ? normalized : "Adhoc";
}

function toShorthandFrequency(frequency?: string[]): string {
  if (!Array.isArray(frequency) || frequency.length === 0) return "";
  const map: Record<string, string> = {
    Mon: "M",
    Tue: "T",
    Wed: "W",
    Thu: "Th",
    Fri: "F",
    Monday: "M",
    Tuesday: "T",
    Wednesday: "W",
    Thursday: "Th",
    Friday: "F",
  };
  return frequency.map((d) => map[d] || d).join(",");
}

function generateProspectPlusId(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `MP-${suffix}`;
}

function generateCrmSearchKeywords(strings: (string | undefined | null)[]): string[] {
  const keywords = new Set<string>();
  const addTokens = (text: string) => {
    const clean = text.toLowerCase().trim();
    if (!clean) return;
    keywords.add(clean);
    const words = clean.split(/[\s\-_.,()&/]+/);
    for (const word of words) {
      if (word.length >= 2) {
        keywords.add(word);
        for (let i = 2; i <= Math.min(word.length, 12); i++) {
          keywords.add(word.substring(0, i));
        }
      }
    }
    if (clean.length >= 3) {
      for (let i = 3; i <= Math.min(clean.length, 20); i++) {
        keywords.add(clean.substring(0, i));
      }
    }
  };
  for (const s of strings) {
    if (s && typeof s === "string") addTokens(s);
  }
  return Array.from(keywords).slice(0, 500);
}

function buildCrmSelectedServices(
  payload: Record<string, any>,
  lpoData: Record<string, any>
): {
  services: CrmServiceSelection[];
  selectedServiceCode: string;
  selectedRate: number;
  selectedServiceInternalId: string;
  monthlyValue: number;
  ampoRate: number;
  pmpoRate: number;
  packageRate: number;
  additionalBagRate: number | null;
} {
  const { service, serviceInternalId, serviceRate, jobType, frequency, date } = payload;

  const defaultAmpoRate = parseFloat(String(lpoData.lpoServiceAMPORate || "10")) || 10;
  const defaultPmpoRate = parseFloat(String(lpoData.lpoServicePMPORate || "10")) || 10;
  const defaultPackageRate = parseFloat(String(lpoData.lpoServiceAMPOPMPORate || "20")) || 20;
  const rawAddBag =
    payload.additionalBagRate ??
    lpoData.lpoServiceAdditionalLPOBagRate ??
    lpoData.lpoServiceAdditionalBagRate ??
    null;
  const additionalBagRate =
    rawAddBag !== null && rawAddBag !== undefined && rawAddBag !== ""
      ? parseFloat(String(rawAddBag)) || null
      : null;

  let selectedServiceCode = "PMPO";
  let fallbackCatalogId = "502";
  let resolvedInternalId = String(serviceInternalId || "").trim();
  let selectedRate = parseFloat(String(serviceRate || "")) || 0;

  if (service === "lpo-to-site" || service === "AMPO") {
    selectedServiceCode = "AMPO";
    fallbackCatalogId = "501";
    if (!resolvedInternalId || resolvedInternalId === "null") {
      resolvedInternalId = String(lpoData.lpoServiceAMPOInternalID || "501");
    }
    if (!selectedRate) selectedRate = defaultAmpoRate;
  } else if (service === "round-trip" || service === "Package: AMPO & PMPO") {
    selectedServiceCode = "Package: AMPO & PMPO";
    fallbackCatalogId = "76";
    if (!resolvedInternalId || resolvedInternalId === "null") {
      resolvedInternalId = String(lpoData.lpoServiceAMPOPMPOInternalID || "76");
    }
    if (!selectedRate) selectedRate = defaultPackageRate;
  } else {
    selectedServiceCode = "PMPO";
    fallbackCatalogId = "502";
    if (!resolvedInternalId || resolvedInternalId === "null") {
      resolvedInternalId = String(lpoData.lpoServicePMPOInternalID || "502");
    }
    if (!selectedRate) selectedRate = defaultPmpoRate;
  }

  const normalizedFrequency = normalizeCrmFrequency(jobType || "one-off", frequency);
  const startDate = date || new Date().toISOString().split("T")[0];

  const primaryServiceSelection: CrmServiceSelection = {
    id: resolvedInternalId || fallbackCatalogId,
    name: selectedServiceCode,
    frequency: normalizedFrequency,
    rate: selectedRate,
    startDate,
  };

  const services: CrmServiceSelection[] = [primaryServiceSelection];

  const weeklyVal = Array.isArray(normalizedFrequency)
    ? selectedRate * normalizedFrequency.length
    : selectedRate;
  const monthlyValue = Array.isArray(normalizedFrequency)
    ? Number((weeklyVal * 4.33).toFixed(2))
    : Number(selectedRate.toFixed(2));

  return {
    services,
    selectedServiceCode,
    selectedRate,
    selectedServiceInternalId: resolvedInternalId || fallbackCatalogId,
    monthlyValue,
    ampoRate: selectedServiceCode === "AMPO" ? selectedRate : defaultAmpoRate,
    pmpoRate: selectedServiceCode === "PMPO" ? selectedRate : defaultPmpoRate,
    packageRate: selectedServiceCode === "Package: AMPO & PMPO" ? selectedRate : defaultPackageRate,
    additionalBagRate,
  };
}

/**
 * Resolves the franchisee from mailplus-outbound-leads-crm `franchisees` collection
 * by matching the new customer's suburb + state + postcode with `ausPostSuburbsJson`
 * where `parent_lpo_id` matches the parent `lpoId`.
 */
async function resolveFranchiseeFromCrmCollection(
  crmDb: FirebaseFirestore.Firestore,
  lpoId: string,
  suburb: string,
  state: string,
  postcode: string
): Promise<{
  franchiseeId: string;
  franchiseeName: string;
  franchiseeEmail: string;
  franchiseePhone: string;
  matchedByParentLpo: boolean;
}> {
  const targetLpoId = String(lpoId || "").trim();
  const targetSuburb = String(suburb || "").trim().toUpperCase();
  const targetState = String(state || "").trim().toUpperCase();
  const targetPostcode = String(postcode || "").trim();

  const franchiseesSnap = await crmDb.collection("franchisees").get();

  let fallbackSuburbMatch: {
    franchiseeId: string;
    franchiseeName: string;
    franchiseeEmail: string;
    franchiseePhone: string;
  } | null = null;

  for (const docSnap of franchiseesSnap.docs) {
    const data = docSnap.data() || {};
    const franchiseeId = String(data.internalId || docSnap.id || "").trim();
    const franchiseeName = String(data.name || "").trim();
    const franchiseeEmail = String(data.email || "").trim();
    const franchiseePhone = String(data.mobile || data.phone || "").trim();

    let suburbsList: any[] = [];
    if (Array.isArray(data.ausPostSuburbsJson)) {
      suburbsList = data.ausPostSuburbsJson;
    } else if (typeof data.ausPostSuburbsJson === "string" && data.ausPostSuburbsJson.trim()) {
      try {
        const parsed = JSON.parse(data.ausPostSuburbsJson);
        if (Array.isArray(parsed)) suburbsList = parsed;
      } catch {
        // ignore invalid JSON
      }
    }

    for (const entry of suburbsList) {
      if (!entry || typeof entry !== "object") continue;
      const entrySuburb = String(entry.suburbs ?? entry.suburb ?? "").trim().toUpperCase();
      const entryState = String(entry.state ?? "").trim().toUpperCase();
      const entryPostcode = String(entry.post_code ?? entry.postcode ?? "").trim();
      const entryParentLpoId = String(entry.parent_lpo_id ?? entry.parentLpoId ?? "").trim();

      const isAddressMatch =
        entrySuburb === targetSuburb &&
        entryState === targetState &&
        entryPostcode === targetPostcode;

      if (isAddressMatch) {
        if (entryParentLpoId === targetLpoId) {
          return {
            franchiseeId,
            franchiseeName,
            franchiseeEmail,
            franchiseePhone,
            matchedByParentLpo: true,
          };
        }
        if (!fallbackSuburbMatch) {
          fallbackSuburbMatch = {
            franchiseeId,
            franchiseeName,
            franchiseeEmail,
            franchiseePhone,
          };
        }
      }
    }
  }

  if (fallbackSuburbMatch) {
    console.warn(
      `[createCustomerViaCrm] No ausPostSuburbsJson entry had parent_lpo_id=${targetLpoId} for ${targetSuburb} ${targetState} ${targetPostcode}. Using 3-way suburb/state/postcode match: ${fallbackSuburbMatch.franchiseeName} (${fallbackSuburbMatch.franchiseeId}).`
    );
    return {
      ...fallbackSuburbMatch,
      matchedByParentLpo: false,
    };
  }

  return {
    franchiseeId: "",
    franchiseeName: "",
    franchiseeEmail: "",
    franchiseePhone: "",
    matchedByParentLpo: false,
  };
}

/**
 * Calls NetSuite API 2527 (script=2527&deploy=1) to create the sub-customer
 * in NetSuite under parent LPO `lpo_id` and write `lpo/{lpoId}/customers/{customerInternalId}`.
 */
async function callNetSuite2527ForSubCustomer(paramsInput: {
  companyName: string;
  unprefixedCompanyName: string;
  lpoId: string;
  franchiseeId: string;
  franchiseeName: string;
  customer: Record<string, any>;
  billing: string;
  jobType: string;
  service: string;
  serviceInternalId: string;
  startDate: string;
  frequencyShorthand: string;
  preferredTime?: string;
  timeConstraintType?: string;
}): Promise<{
  success: boolean;
  customerInternalId?: string;
  customerEntityId?: string;
  salesRecordInternalId?: string;
  message: string;
}> {
  const baseUrl =
    "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2527&deploy=1&compid=1048144&ns-at=AAEJ7tMQJX8dMLsjS5TGMacB9-M8pUB6q50I_ptxbLYqKZ_HR3c";

  const params = new URLSearchParams({
    lpo_id: paramsInput.lpoId,
    company: paramsInput.unprefixedCompanyName || paramsInput.companyName,
    firstName: String(paramsInput.customer.firstName || "").trim(),
    lastName: String(paramsInput.customer.lastName || "").trim(),
    email: String(paramsInput.customer.email || "").trim(),
    phone: String(paramsInput.customer.phone || "").trim(),
    address: String(paramsInput.customer.address || "").trim(),
    address2: String(paramsInput.customer.address2 || "").trim(),
    street: String(paramsInput.customer.address || "").trim(),
    suburb: String(paramsInput.customer.suburb || "").trim(),
    state: String(paramsInput.customer.state || "").trim(),
    postcode: String(paramsInput.customer.postcode || "").trim(),
    lat: (paramsInput.customer.coordinates?.lat ?? "").toString(),
    lng: (paramsInput.customer.coordinates?.lng ?? "").toString(),
    service_name: paramsInput.service || "null",
    service_internal_id: paramsInput.serviceInternalId || "null",
    billing: paramsInput.billing,
    jobType: paramsInput.jobType,
    startDate: paramsInput.startDate,
    frequency: paramsInput.frequencyShorthand || "",
    preferredTime: paramsInput.preferredTime || "",
    timeConstraintType: paramsInput.timeConstraintType || "AFTER",
  });

  if (paramsInput.franchiseeId) {
    params.append("franchisee_id", paramsInput.franchiseeId);
    params.append("franchisee", paramsInput.franchiseeId);
  }
  if (paramsInput.franchiseeName) {
    params.append("franchisee_name", paramsInput.franchiseeName);
  }

  const url = `${baseUrl}&${params.toString()}`;
  console.log(
    `[createCustomerViaCrm] Calling NetSuite Script 2527 for "${paramsInput.companyName}" (LPO: ${paramsInput.lpoId}, Zee: ${paramsInput.franchiseeId})...`
  );

  const response = await fetch(url, { method: "GET" });
  const responseBody = await response.text();

  if (!response.ok) {
    console.error(
      `[createCustomerViaCrm] NetSuite 2527 failed (${response.status}): ${responseBody}`
    );
    return {
      success: false,
      message: `NetSuite API 2527 failed with status ${response.status}: ${responseBody}`,
    };
  }

  try {
    const json = JSON.parse(responseBody);
    const returnedId =
      json.customerInternalId ||
      json.leadID ||
      json.leadId ||
      json.internalid ||
      json.id;
    const salesRecordId =
      json.salesRecordInternalID ||
      json.salesRecordInternalId ||
      json.salesrecordid ||
      json.salesRecordId ||
      json.sales_record_id;
    const entityId = json.customerEntityId || json.entityId;

    if (json.success && returnedId) {
      return {
        success: true,
        customerInternalId: String(returnedId).trim(),
        customerEntityId: entityId ? String(entityId).trim() : undefined,
        salesRecordInternalId: salesRecordId
          ? String(salesRecordId).trim()
          : undefined,
        message: json.message || "Sub-customer created in NetSuite (2527).",
      };
    }
    return {
      success: false,
      message: json.message || `NetSuite 2527 error: ${responseBody}`,
    };
  } catch {
    return {
      success: false,
      message: `Invalid JSON response from NetSuite 2527: ${responseBody}`,
    };
  }
}

/**
 * Callable Cloud Function: createCustomerViaCrm
 * Creates a new LPO sub-customer across:
 * 1. NetSuite (via API 2527 under parent LPO `lpo_id`)
 * 2. LPO.Plus (`lpoconnect` -> `lpo/{lpoId}/customers/{customerInternalId}`)
 * 3. ProspectPlus (`mailplus-outbound-leads-crm` -> `leads/{customerInternalId}` & `companies/{customerInternalId}` with selected job service(s))
 * All 3 systems share the exact same numeric customer ID (`customerInternalId`).
 */
export const createCustomerViaCrm = onCall(
  {
    cors: true,
    timeoutSeconds: 120,
  },
  async (request) => {
    await validateActiveUser(request.auth);

    const data = request.data || {};
    const lpoId = String(data.lpoId || data.lpo_id || "").trim();
    const customer = data.customer || {};
    const billing = (data.billing || "lpo") as "lpo" | "customer";
    const jobType = (data.jobType || "one-off") as "one-off" | "scheduled";

    if (!lpoId || !customer.company) {
      throw new HttpsError(
        "invalid-argument",
        "Missing required fields: lpoId and customer.company are required."
      );
    }

    const db = getDB();
    await assertLpoAccess(
      db,
      request.auth,
      lpoId,
      "You do not have permission to create customers for this LPO."
    );
    const crmDb = getCrmDB();

    // Fetch parent LPO document from lpoconnect for service rates & metadata
    let lpoData: Record<string, any> = { ...(data.lpoDetails || {}) };
    try {
      const lpoSnap = await db.collection("lpo").doc(lpoId).get();
      if (lpoSnap.exists) {
        lpoData = { ...(lpoSnap.data() || {}), ...lpoData };
      }
    } catch (e) {
      console.warn(`[createCustomerViaCrm] Failed to read lpo/${lpoId} from lpoconnect:`, e);
    }

    // 1. Resolve Franchisee from mailplus-outbound-leads-crm `franchisees` collection (`ausPostSuburbsJson`)
    let matchedFranchiseeId = "";
    let matchedFranchiseeName = "";
    let matchedFranchiseeEmail = "";
    let matchedFranchiseePhone = "";

    try {
      const franchiseeMatch = await resolveFranchiseeFromCrmCollection(
        crmDb,
        lpoId,
        customer.suburb,
        customer.state,
        customer.postcode
      );
      matchedFranchiseeId = franchiseeMatch.franchiseeId;
      matchedFranchiseeName = franchiseeMatch.franchiseeName;
      matchedFranchiseeEmail = franchiseeMatch.franchiseeEmail;
      matchedFranchiseePhone = franchiseeMatch.franchiseePhone;
    } catch (crmErr: any) {
      console.warn(
        "[createCustomerViaCrm] Direct read of mailplus-outbound-leads-crm.franchisees failed; ProspectPlus API will resolve franchisee:",
        crmErr?.message || crmErr
      );
    }

    const prospectPlusApiUrl =
      process.env.PROSPECTPLUS_API_URL ||
      "https://prospectplus.com.au/api/lpo-plus/create-subcustomer";

    // 2. Prefix Company Name with "LPO - " if billing === 'lpo'
    const rawCompany = String(customer.company || "").trim();
    const unprefixedCompany = rawCompany.replace(/^lpo\s*-\s*/i, "").trim();
    const effectiveCompanyName =
      billing === "lpo"
        ? `LPO - ${unprefixedCompany}`
        : rawCompany;

    const startDate = data.date || new Date().toISOString().split("T")[0];

    // 3. Call NetSuite API 2527 (unless existingNumericId was already provided)
    let newNumericId = String(data.existingNumericId || "").trim();
    let salesRecordInternalId: string | null =
      data.existingSalesRecordInternalId || null;
    let customerEntityId: string | null = data.customerEntityId || null;

    if (!newNumericId) {
      const nsResult = await callNetSuite2527ForSubCustomer({
        companyName: effectiveCompanyName,
        unprefixedCompanyName: unprefixedCompany,
        lpoId,
        franchiseeId: matchedFranchiseeId,
        franchiseeName: matchedFranchiseeName,
        customer,
        billing,
        jobType,
        service: data.service || "site-to-lpo",
        serviceInternalId: String(data.serviceInternalId || "null"),
        startDate,
        frequencyShorthand:
          data.frequencyShorthand || toShorthandFrequency(data.frequency),
        preferredTime: data.preferredTime,
        timeConstraintType: data.timeConstraintType || "AFTER",
      });

      if (!nsResult.success || !nsResult.customerInternalId) {
        return {
          success: false,
          message:
            nsResult.message ||
            "Failed to create customer record in NetSuite (API 2527).",
        };
      }

      newNumericId = String(nsResult.customerInternalId).trim();
      if (nsResult.salesRecordInternalId) {
        salesRecordInternalId = nsResult.salesRecordInternalId;
      }
      if (nsResult.customerEntityId) {
        customerEntityId = nsResult.customerEntityId;
      }
    }

    // 4. Read lpo/{lpoId}/customers/{newNumericId} written by NetSuite 2527 so we capture its service internal IDs, customerEntityId, and salesRecordInternalID
    try {
      const existingSubCustSnap = await db
        .collection("lpo")
        .doc(lpoId)
        .collection("customers")
        .doc(newNumericId)
        .get();
      if (existingSubCustSnap.exists) {
        const subCustData = existingSubCustSnap.data() || {};
        lpoData = { ...lpoData, ...subCustData };
        if (!salesRecordInternalId) {
          salesRecordInternalId =
            subCustData.salesRecordInternalID ||
            subCustData.salesRecordInternalId ||
            null;
        }
        if (!customerEntityId) {
          customerEntityId =
            subCustData.customerEntityId || subCustData.entityId || null;
        }
        if (!matchedFranchiseeId && subCustData.franchisee) {
          matchedFranchiseeId = String(subCustData.franchisee).trim();
          matchedFranchiseeName = String(
            subCustData.franchiseeText || ""
          ).trim();
        }
      }
    } catch (readSubCustErr) {
      console.warn(
        `[createCustomerViaCrm] Warning reading lpo/${lpoId}/customers/${newNumericId}:`,
        readSubCustErr
      );
    }

    // 5. Build Selected Services array (`ServiceSelection[]`) enriched with the 2527 service internal IDs
    const serviceInfo = buildCrmSelectedServices(data, lpoData);
    const nowIso = new Date().toISOString();
    const parentCompanyName =
      data.lpoName || lpoData.lpoParentName || lpoData.companyName || lpoData.name || "";
    const parentEmail =
      data.lpoEmail || lpoData.lpoContactEmail || lpoData.customerEmail || lpoData.email || "";

    // 6. Sync Sub-Customer to ProspectPlus (`mailplus-outbound-leads-crm` -> `leads/{newNumericId}` & `companies/{newNumericId}`)
    // First try calling the ProspectPlus API endpoint with `existingNumericId = newNumericId` (which has native access to mailplus-outbound-leads-crm),
    // and also attempt direct write to `crmDb` if accessible.
    let syncedViaProspectPlusApi = false;
    try {
      const syncResp = await fetch(prospectPlusApiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...data,
          lpoId,
          lpoName: parentCompanyName,
          lpoEmail: parentEmail,
          lpoDetails: lpoData,
          existingNumericId: newNumericId,
          existingSalesRecordInternalId: salesRecordInternalId || undefined,
          customerEntityId: customerEntityId || newNumericId,
          serviceInternalId: serviceInfo.selectedServiceInternalId,
          serviceRate: serviceInfo.selectedRate,
        }),
      });
      const syncJson: any = await syncResp.json();
      if (syncResp.ok && syncJson?.success) {
        syncedViaProspectPlusApi = true;
        if (syncJson.franchisee) {
          matchedFranchiseeId = syncJson.franchisee;
          matchedFranchiseeName = syncJson.franchiseeText || matchedFranchiseeName;
          matchedFranchiseeEmail = syncJson.franchiseeEmail || matchedFranchiseeEmail;
          matchedFranchiseePhone = syncJson.franchiseePhone || matchedFranchiseePhone;
        }
      }
    } catch (syncApiErr) {
      console.warn(
        `[createCustomerViaCrm] ProspectPlus API sync warning for ${newNumericId}:`,
        syncApiErr
      );
    }

    if (!syncedViaProspectPlusApi) {
      const crmCustomerStatus = billing === "lpo" ? "Signed" : "Quote Sent";
      const crmLeadStatus = billing === "lpo" ? "Won" : "Quote Sent";
      const contactFullName =
        `${customer.firstName || ""} ${customer.lastName || ""}`.trim() ||
        "Primary Contact";
      const prospectPlusId = generateProspectPlusId();
      const resolvedEntityId = customerEntityId || newNumericId;

      const searchKeywords = generateCrmSearchKeywords([
        effectiveCompanyName,
        unprefixedCompany,
        rawCompany,
        newNumericId,
        resolvedEntityId,
        contactFullName,
        customer.email,
        customer.phone,
        customer.address,
        customer.address2,
        customer.suburb,
        customer.state,
        customer.postcode,
        parentCompanyName,
        lpoId,
        matchedFranchiseeName,
      ]);

      const primaryContactItem = {
        id: "primary",
        name: contactFullName,
        firstName: customer.firstName || "",
        lastName: customer.lastName || "",
        email: customer.email || "",
        phone: customer.phone || "",
        title: "Primary Contact",
        role: "Primary",
        decisionMaker: true,
        receiveInvoices: billing === "customer",
        createdAt: nowIso,
      };

      const crmLeadDoc: Record<string, any> = {
        id: newNumericId,
        entityId: resolvedEntityId,
        internalId: newNumericId,
        internalid: newNumericId,
        netsuiteId: newNumericId,
        customerInternalId: newNumericId,
        customerEntityId: resolvedEntityId,
        prospectPlusId,
        salesRecordInternalId,
        companyName: effectiveCompanyName,
        tradingName: unprefixedCompany,
        customerStatus: crmCustomerStatus,
        status: crmLeadStatus,
        dateLeadEntered: nowIso,
        searchKeywords,
        bucket: "lpo_network",
        campaign: "LPO Network Onboarding",
        source: "LPO.Plus Portal",
        leadSource: "LPO.Plus Portal",
        industryCategory: "Other Services",
        isParentLead: false,
        isChildLead: true,
        isLpoSubCustomer: true,
        is_lpo_subcustomer: true,
        parentLeadId: lpoId,
        parentCompanyId: lpoId,
        parentId: lpoId,
        parentCustomer: lpoId,
        parentCustomerName: parentCompanyName,
        lpoParentInternalID: lpoId,
        lpoLeadName: parentCompanyName,
        franchisee: matchedFranchiseeName || "Unassigned",
        franchiseeId: matchedFranchiseeId || null,
        franchiseeInternalId: matchedFranchiseeId || null,
        franchisee_id: matchedFranchiseeId || null,
        franchisee_name: matchedFranchiseeName || null,
        franchiseeEmail: matchedFranchiseeEmail || null,
        franchiseePhone: matchedFranchiseePhone || null,
        contactName: contactFullName,
        firstName: customer.firstName || "",
        lastName: customer.lastName || "",
        customerEmail: customer.email || "",
        email: customer.email || "",
        customerServiceEmail: customer.email || "",
        invoiceEmail:
          billing === "lpo" ? parentEmail || customer.email : customer.email,
        customerPhone: customer.phone || "",
        phone: customer.phone || "",
        contacts: [primaryContactItem],
        contactCount: 1,
        address1: customer.address || "",
        address2: customer.address2 || "",
        street: customer.address || "",
        city: customer.suburb || "",
        suburb: customer.suburb || "",
        state: customer.state || "",
        zip: customer.postcode || "",
        postcode: customer.postcode || "",
        country: "Australia",
        latitude: customer.coordinates?.lat ?? null,
        longitude: customer.coordinates?.lng ?? null,
        address: {
          addr1: customer.address || "",
          addr2: customer.address2 || "",
          street: customer.address || "",
          city: customer.suburb || "",
          state: customer.state || "",
          zip: customer.postcode || "",
          country: "Australia",
          lat: customer.coordinates?.lat,
          lng: customer.coordinates?.lng,
        },
        shippingAddress: {
          addr1: customer.address || "",
          addr2: customer.address2 || "",
          street: customer.address || "",
          city: customer.suburb || "",
          state: customer.state || "",
          zip: customer.postcode || "",
          country: "Australia",
          lat: customer.coordinates?.lat,
          lng: customer.coordinates?.lng,
        },
        billingAddress: {
          addr1: customer.address || "",
          addr2: customer.address2 || "",
          street: customer.address || "",
          city: customer.suburb || "",
          state: customer.state || "",
          zip: customer.postcode || "",
          country: "Australia",
        },
        services: serviceInfo.services,
        selectedServiceOption: serviceInfo.selectedServiceCode,
        ampoRate: serviceInfo.ampoRate,
        pmpoRate: serviceInfo.pmpoRate,
        packageRate: serviceInfo.packageRate,
        additionalBagRate: serviceInfo.additionalBagRate,
        monthlyValue: serviceInfo.monthlyValue,
        mrr: serviceInfo.monthlyValue,
        estimatedMrr: serviceInfo.monthlyValue,
        billing,
        jobType,
        preferredTime: data.preferredTime || "",
        timeConstraintType: data.timeConstraintType || "AFTER",
        deliveryInstructions: customer.instructions || "",
        notes: customer.instructions || "",
        salesRepAssigned: "Kerry O'Neill",
        salesRepAssignedEmail: "kerry.oneill@mailplus.com.au",
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      try {
        const crmLeadRef = crmDb.collection("leads").doc(newNumericId);
        await crmLeadRef.set(crmLeadDoc, { merge: true });
        await crmLeadRef
          .collection("contacts")
          .doc("primary")
          .set(primaryContactItem, { merge: true });

        if (billing === "lpo") {
          const crmCompanyRef = crmDb.collection("companies").doc(newNumericId);
          await crmCompanyRef.set(crmLeadDoc, { merge: true });
          await crmCompanyRef
            .collection("contacts")
            .doc("primary")
            .set(primaryContactItem, { merge: true });
        }

        await crmDb.collection("leads").doc(lpoId).set(
          {
            createdChildLeadIds:
              admin.firestore.FieldValue.arrayUnion(newNumericId),
            updatedAt: nowIso,
          },
          { merge: true }
        );
        await crmDb.collection("companies").doc(lpoId).set(
          {
            createdChildLeadIds:
              admin.firestore.FieldValue.arrayUnion(newNumericId),
            updatedAt: nowIso,
          },
          { merge: true }
        );
      } catch (crmDirectErr) {
        console.warn(
          `[createCustomerViaCrm] Direct CRM fallback write warning for ${newNumericId}:`,
          crmDirectErr
        );
      }
    }

    // 7. Update Sub-Customer in LPO.Plus (`lpoconnect` -> `lpo/{lpoId}/customers/{newNumericId}`)
    const initialStatus =
      billing === "lpo" ? "Active" : "Awaiting T&C's to be Accepted";
    const linkedZeeDetails = matchedFranchiseeName
      ? [
          matchedFranchiseeEmail
            ? `${matchedFranchiseeName},${matchedFranchiseeEmail}${matchedFranchiseePhone ? `,${matchedFranchiseePhone}` : ""}`
            : matchedFranchiseeName,
        ]
      : lpoData.linkedZeeDetails || [];

    const lpoCustomerDoc: Record<string, any> = {
      id: newNumericId,
      companyId: newNumericId,
      customerInternalId: newNumericId,
      netsuiteId: newNumericId,
      customerEntityId: customerEntityId || newNumericId,
      salesRecordInternalID: salesRecordInternalId,
      salesRecordInternalId,
      lpoParentInternalID: lpoId,
      lpo_id: lpoId,
      companyName: unprefixedCompany,
      company_name: unprefixedCompany,
      firstName: customer.firstName || "",
      first_name: customer.firstName || "",
      lastName: customer.lastName || "",
      last_name: customer.lastName || "",
      customerEmail: customer.email || "",
      email: customer.email || "",
      customerPhone: customer.phone || "",
      phone: customer.phone || "",
      address1: customer.address || "",
      address2: customer.address2 || "",
      street: customer.address || "",
      city: customer.suburb || "",
      suburb: customer.suburb || "",
      state: customer.state || "",
      postcode: customer.postcode || "",
      zip: customer.postcode || "",
      coordinates: customer.coordinates || null,
      instructions: customer.instructions || "",
      franchisee: matchedFranchiseeId || "",
      franchiseeText: matchedFranchiseeName || "",
      linkedZeeDetails,
      billing,
      jobType,
      jobtype: jobType,
      status: initialStatus,
      services: serviceInfo.services,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    await db
      .collection("lpo")
      .doc(lpoId)
      .collection("customers")
      .doc(newNumericId)
      .set(lpoCustomerDoc, { merge: true });

    console.log(
      `[createCustomerViaCrm] Successfully created sub-customer ${newNumericId} ("${effectiveCompanyName}") via NetSuite 2527, ProspectPlus, and LPO.Plus.`
    );

    return {
      success: true,
      customerInternalId: newNumericId,
      customerEntityId: customerEntityId || newNumericId,
      leadId: newNumericId,
      salesRecordInternalId,
      companyName: unprefixedCompany,
      crmCompanyName: effectiveCompanyName,
      franchisee: matchedFranchiseeId,
      franchiseeText: matchedFranchiseeName,
      status: initialStatus,
      services: serviceInfo.services,
      message:
        "Sub-customer created in NetSuite (2527), ProspectPlus, and LPO.Plus.",
    };
  }
);

/**
 * Publicly resolves the franchisee list for a request page (/request/:id)
 * without exposing the lpo/{lpoId}/customers collection to unauthenticated clients.
 */
export const getPublicRequestFranchisees = onCall(
  { cors: true },
  async (request) => {
    const requestId = request.data?.requestId;
    if (!requestId || typeof requestId !== "string") {
      throw new HttpsError("invalid-argument", "requestId is required.");
    }

    const db = getDB();
    const reqSnap = await db.collection("requests").doc(requestId).get();
    if (!reqSnap.exists) {
      return { franchisees: [] };
    }

    const reqData = reqSnap.data() || {};
    const lpoId = reqData.lpo_id;
    const customerId = reqData.netsuiteCustomerId;
    if (!lpoId || !customerId) {
      return { franchisees: [] };
    }

    const custSnap = await db
      .collection(`lpo/${lpoId}/customers`)
      .where("customerInternalId", "==", customerId)
      .limit(1)
      .get();

    if (custSnap.empty) {
      return { franchisees: [] };
    }

    const data = custSnap.docs[0].data() || {};
    const ids = String(data.franchisee || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const names = String(data.franchiseeText || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const franchisees = ids.map((id, index) => ({
      id,
      name: names[index] || id,
    }));

    return { franchisees };
  }
);

/**
 * Resolves a user's sign-in email from their mobile number without exposing
 * the users collection to unauthenticated clients.
 */
export const resolveEmailByMobile = onCall(
  { cors: true },
  async (request) => {
    const rawMobile = request.data?.mobile;
    if (!rawMobile || typeof rawMobile !== "string") {
      throw new HttpsError("invalid-argument", "mobile is required.");
    }

    const cleanedMobile = rawMobile.replace(/\s+/g, "");
    if (!cleanedMobile) {
      throw new HttpsError("invalid-argument", "mobile is required.");
    }

    const db = getDB();
    const snap = await db
      .collection("users")
      .where("mobile", "==", cleanedMobile)
      .limit(1)
      .get();

    if (snap.empty) {
      throw new HttpsError(
        "not-found",
        "No account found with this mobile number. Please check or sign in with email."
      );
    }

    const email = snap.docs[0].data()?.email;
    if (!email) {
      throw new HttpsError("not-found", "No email associated with this account.");
    }

    return { email };
  }
);

const getAustraliaDateInfo = () => {
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const todayDayName = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney",
    weekday: "short",
  }).format(now);
  return { today, todayDayName };
};

/**
 * Publicly accepts a job request from /request/:id on behalf of an operator/franchisee
 * without exposing scheduled_jobs, jobs, or lpo/{lpoId}/customers to unauthenticated clients.
 */
export const acceptPublicJobRequest = onCall(
  { cors: true },
  async (request) => {
    const requestId = request.data?.requestId;
    const tentativeTime =
      typeof request.data?.tentativeTime === "string"
        ? request.data.tentativeTime.trim()
        : "";
    const zeeId =
      typeof request.data?.zeeId === "string" && request.data.zeeId.trim()
        ? request.data.zeeId.trim()
        : null;

    if (!requestId || typeof requestId !== "string") {
      throw new HttpsError("invalid-argument", "requestId is required.");
    }
    if (!tentativeTime) {
      throw new HttpsError("invalid-argument", "tentativeTime is required.");
    }

    const fallbackDateInfo = getAustraliaDateInfo();
    const clientToday = request.data?.today;
    const today =
      typeof clientToday === "string" && /^\d{4}-\d{2}-\d{2}$/.test(clientToday)
        ? clientToday
        : fallbackDateInfo.today;
    const clientDayName = request.data?.todayDayName;
    const validDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const todayDayName =
      typeof clientDayName === "string" && validDays.includes(clientDayName)
        ? clientDayName
        : fallbackDateInfo.todayDayName;

    const db = getDB();
    const reqRef = db.collection("requests").doc(requestId);
    const reqSnap = await reqRef.get();

    if (!reqSnap.exists) {
      throw new HttpsError("not-found", "Request not found.");
    }

    const reqData = reqSnap.data() || {};
    if (reqData.status === "awaiting-activation") {
      throw new HttpsError(
        "failed-precondition",
        "This customer is still awaiting T&C activation."
      );
    }
    if (
      reqData.status === "awaiting-driver" ||
      reqData.status === "completed" ||
      reqData.status === "cancelled"
    ) {
      throw new HttpsError(
        "failed-precondition",
        "This job request has already been processed."
      );
    }

    const lpoId = reqData.lpo_id;
    if (!lpoId || typeof lpoId !== "string") {
      throw new HttpsError(
        "failed-precondition",
        "LPO information missing for this request."
      );
    }

    const netsuiteCustomerId =
      reqData.netsuiteCustomerId || reqData.customer?.netsuiteId || "";

    let serviceInternalId = "";
    let serviceRate = "";

    if (reqData.customer?.company) {
      try {
        const custSnap = await db
          .collection(`lpo/${lpoId}/customers`)
          .where("companyName", "==", reqData.customer.company)
          .limit(1)
          .get();

        if (!custSnap.empty) {
          const c = custSnap.docs[0].data() || {};
          if (reqData.service === "lpo-to-site") {
            serviceInternalId = c.lpoServiceAMPOInternalID || "";
            serviceRate = c.lpoServiceAMPORate || "";
          } else if (reqData.service === "site-to-lpo") {
            serviceInternalId = c.lpoServicePMPOInternalID || "";
            serviceRate = c.lpoServicePMPORate || "";
          } else if (reqData.service === "round-trip") {
            serviceInternalId = c.lpoServiceAMPOPMPOInternalID || "";
            serviceRate = c.lpoServiceAMPOPMPORate || "";
          }
        }
      } catch (err) {
        console.error("Error fetching customer service metadata:", err);
      }
    }

    let finalJobId = "";
    let templateRef: admin.firestore.DocumentReference | null = null;
    let jobDocRef: admin.firestore.DocumentReference | null = null;
    const acceptedCustId = zeeId || reqData.jobAcceptedCustInternalId || null;

    if (reqData.jobType === "scheduled") {
      templateRef = await db.collection("scheduled_jobs").add({
        ...reqData,
        lpo_id: lpoId,
        status: "awaiting-driver",
        serviceInternalId,
        serviceRate,
        createdAt: new Date(),
        originalRequestId: requestId,
        operatorNetSuiteId: null,
        operatorName: null,
        operatorEmail: null,
        operatorPhone: null,
        jobAcceptedCustInternalId: acceptedCustId,
        tentativeTime,
      });

      finalJobId = templateRef.id;

      if (
        reqData.date &&
        reqData.date <= today &&
        Array.isArray(reqData.frequency) &&
        reqData.frequency.includes(todayDayName)
      ) {
        jobDocRef = await db.collection("jobs").add({
          ...reqData,
          lpo_id: lpoId,
          status: "awaiting-driver",
          syncedWithNetSuite: false,
          serviceInternalId,
          serviceRate,
          createdAt: new Date(),
          jobType: "scheduled_instance",
          scheduledJobId: templateRef.id,
          date: today,
          originalRequestId: requestId,
          operatorNetSuiteId: null,
          operatorName: null,
          operatorEmail: null,
          operatorPhone: null,
          jobAcceptedCustInternalId: acceptedCustId,
          tentativeTime,
        });
        finalJobId = jobDocRef.id;
      }
    } else {
      jobDocRef = await db.collection("jobs").add({
        ...reqData,
        lpo_id: lpoId,
        status: "awaiting-driver",
        syncedWithNetSuite: false,
        serviceInternalId,
        serviceRate,
        createdAt: new Date(),
        originalRequestId: requestId,
        operatorNetSuiteId: null,
        operatorName: null,
        operatorEmail: null,
        operatorPhone: null,
        jobAcceptedCustInternalId: acceptedCustId,
        tentativeTime,
      });
      finalJobId = jobDocRef.id;
    }

    let currentAcceptedCustId = acceptedCustId || "";
    let currentServiceInternalId = serviceInternalId;

    if (finalJobId) {
      const SECOND_NETSUITE_API =
        "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2536&deploy=1&compid=1048144&ns-at=AAEJ7tMQhaB4QYR7Pw-EtSlrxcIMl2il8br6cxfmm6xmf7VP-1w";

      const params2536 = new URLSearchParams({
        job_id: finalJobId,
        lpo_id: lpoId,
        customer_id: netsuiteCustomerId,
        email: reqData.customer?.email || "",
        firstName: reqData.customer?.firstName || "",
        service: reqData.service || "",
        date: reqData.date || "null",
        frequency:
          reqData.jobType === "scheduled"
            ? (Array.isArray(reqData.frequency) ? reqData.frequency.join(",") : "") || "null"
            : "null",
        zee_id: zeeId || reqData.customer?.franchisee || "",
      });

      try {
        const res2536 = await fetch(`${SECOND_NETSUITE_API}&${params2536.toString()}`);
        const data2536: any = await res2536.json();

        if (data2536.jobAcceptedCustInternalId || data2536.serviceInternalId) {
          const updates: Record<string, any> = {};
          if (data2536.jobAcceptedCustInternalId) {
            updates.jobAcceptedCustInternalId = data2536.jobAcceptedCustInternalId;
            currentAcceptedCustId = data2536.jobAcceptedCustInternalId;
          }
          if (data2536.serviceInternalId) {
            updates.serviceInternalId = data2536.serviceInternalId;
            currentServiceInternalId = data2536.serviceInternalId;
          }

          if (templateRef) {
            await templateRef.update(updates);
          }
          if (jobDocRef) {
            await jobDocRef.update(updates);
          }
          await reqRef.update(updates);
        }
      } catch (err) {
        console.error("NetSuite Confirmation (2536) Error:", err);
      }
    }

    if (reqData.date === today && jobDocRef) {
      const NETSUITE_API =
        "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2529&deploy=1&compid=1048144&ns-at=AAEJ7tMQUHvAyCn2ri9BfAPTI9fsSABUWunIfqrEj4J_2hC-e3o";

      const params2529 = new URLSearchParams({
        job_id: jobDocRef.id,
        billing: reqData.billing || "",
        customer_id: netsuiteCustomerId,
        accepted_cust_id: currentAcceptedCustId,
        jobAcceptedCustInternalId: currentAcceptedCustId,
        instructions: reqData.customer?.instructions || "",
        job_type: reqData.jobType || "",
        lpo_id: lpoId,
        request_id: requestId,
        preferred_time: reqData.preferredTime || "",
        service_name: reqData.service || "null",
        service_internal_id: currentServiceInternalId || "null",
        date: reqData.date || "null",
        address2: reqData.customer?.address2 || "",
      });

      try {
        await fetch(`${NETSUITE_API}&${params2529.toString()}`);
      } catch (err) {
        console.error("NetSuite Sync (2529) Error:", err);
      }
    }

    const acceptMessage = {
      sender: "operator",
      text: `Job Accepted. Tentative service time: ${tentativeTime}`,
      timestamp: new Date().toISOString(),
      zee: zeeId,
    };

    await reqRef.update({
      status: "awaiting-driver",
      tentativeTime,
      chat: admin.firestore.FieldValue.arrayUnion(acceptMessage),
    });

    return {
      success: true,
      jobId: finalJobId,
      templateId: templateRef?.id || null,
    };
  }
);


