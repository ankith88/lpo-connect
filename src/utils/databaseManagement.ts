import { 
  collection, 
  doc, 
  deleteDoc, 
  getDocs, 
  getDoc,
  writeBatch, 
  query, 
  where 
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { formatDateForInput } from './scheduling';

export interface LpoDeletionImpact {
  customersCount: number;
  usersCount: number;
  requestsCount: number;
}

export interface ActiveOrScheduledJobsCheck {
  canProceed: boolean;
  activeJobsToday: any[];
  scheduledJobs: any[];
  reason?: string;
}

/**
 * Returns true if a recurring schedule is no longer active (cancelled, rejected, deleted, or stopped).
 */
function isScheduleFinished(sched: any): boolean {
  return (
    ['cancelled', 'rejected', 'deleted'].includes(sched.status) ||
    sched.recurrenceStatus === 'stopped'
  );
}

/**
 * Checks whether a given record (job, request, schedule) belongs to a customer.
 * Matches on doc ID, NetSuite ID, company ID, or sanitized company name.
 */
export function doesRecordMatchCustomer(record: any, customer: any): boolean {
  if (!record || !customer) return false;

  const targetIds = new Set<string>();
  if (customer.id) targetIds.add(String(customer.id).trim().toLowerCase());
  if (customer.companyId) targetIds.add(String(customer.companyId).trim().toLowerCase());
  if (customer.customerInternalId) targetIds.add(String(customer.customerInternalId).trim().toLowerCase());
  if (customer.netsuiteId) targetIds.add(String(customer.netsuiteId).trim().toLowerCase());

  const recCustId = record.netsuiteCustomerId || record.customer?.netsuiteId || record.customerId;
  if (recCustId && targetIds.has(String(recCustId).trim().toLowerCase())) {
    return true;
  }

  const custCompany = (customer.companyName || customer.company_name || customer.name || '').trim().toLowerCase();
  const recCompany = (record.customer?.company || record.companyName || record.company || '').trim().toLowerCase();

  // Strip possible 'LPO - ' prefix when comparing company names
  const cleanCustComp = custCompany.replace(/^lpo\s*-\s*/i, '').trim();
  const cleanRecComp = recCompany.replace(/^lpo\s*-\s*/i, '').trim();

  if (cleanCustComp && cleanRecComp && cleanCustComp === cleanRecComp) {
    return true;
  }

  return false;
}

/**
 * Business Rule Check:
 * A subcustomer cannot be cancelled or deleted if:
 * 1. They have any active jobs for today (date === today and not completed, cancelled, or rejected).
 * 2. They have any scheduled jobs (recurring templates in scheduled_jobs or future jobs/requests).
 */
export async function checkSubcustomerCanBeModified(
  lpoId: string, 
  customer: any
): Promise<ActiveOrScheduledJobsCheck> {
  if (!lpoId || !customer) {
    return { canProceed: true, activeJobsToday: [], scheduledJobs: [] };
  }

  const today = formatDateForInput(new Date());

  try {
    const [jobsSnap, reqsSnap, schedSnap] = await Promise.all([
      getDocs(query(collection(db, 'jobs'), where('lpo_id', '==', lpoId))),
      getDocs(query(collection(db, 'requests'), where('lpo_id', '==', lpoId))),
      getDocs(query(collection(db, 'scheduled_jobs'), where('lpo_id', '==', lpoId)))
    ]);

    const activeJobsToday: any[] = [];
    const scheduledJobs: any[] = [];

    // 1. Check jobs collection
    jobsSnap.docs.forEach(docSnap => {
      const job: any = { id: docSnap.id, ...docSnap.data() };
      if (!doesRecordMatchCustomer(job, customer)) return;

      const isFinished = ['completed', 'cancelled', 'rejected'].includes(job.status);
      if (!isFinished) {
        if (job.date === today) {
          activeJobsToday.push({ ...job, source: 'job' });
        } else if (job.date > today) {
          scheduledJobs.push({ ...job, source: 'future-job' });
        }
      }
    });

    // 2. Check requests collection
    reqsSnap.docs.forEach(docSnap => {
      const req: any = { id: docSnap.id, ...docSnap.data() };
      if (!doesRecordMatchCustomer(req, customer)) return;

      const isFinished = ['cancelled', 'rejected'].includes(req.status);
      if (!isFinished) {
        if (req.date === today) {
          activeJobsToday.push({ ...req, source: 'request' });
        } else if (req.date > today) {
          scheduledJobs.push({ ...req, source: 'future-request' });
        }
      }
    });

    // 3. Check recurring schedules collection
    schedSnap.docs.forEach(docSnap => {
      const sched: any = { id: docSnap.id, ...docSnap.data() };
      if (!doesRecordMatchCustomer(sched, customer)) return;

      if (!isScheduleFinished(sched)) {
        scheduledJobs.push({ ...sched, source: 'recurring-schedule' });
      }
    });

    const canProceed = activeJobsToday.length === 0 && scheduledJobs.length === 0;
    let reason: string | undefined;

    if (!canProceed) {
      const reasons: string[] = [];
      if (activeJobsToday.length > 0) {
        reasons.push(`${activeJobsToday.length} active job(s) for today`);
      }
      if (scheduledJobs.length > 0) {
        reasons.push(`${scheduledJobs.length} scheduled job(s) or recurring schedule(s)`);
      }
      reason = `This subcustomer has ${reasons.join(' and ')}.`;
    }

    return {
      canProceed,
      activeJobsToday,
      scheduledJobs,
      reason
    };
  } catch (err) {
    console.error('Error validating subcustomer active/scheduled jobs:', err);
    throw err;
  }
}

/**
 * Business Rule Check for Main LPO:
 * An LPO facility cannot be deleted from the database if:
 * Any subcustomer or operation under this LPO has active jobs for today or scheduled jobs.
 */
export async function checkLpoCanBeDeleted(lpoId: string): Promise<ActiveOrScheduledJobsCheck> {
  if (!lpoId) {
    return { canProceed: true, activeJobsToday: [], scheduledJobs: [] };
  }

  const today = formatDateForInput(new Date());

  try {
    const [jobsSnap, reqsSnap, schedSnap] = await Promise.all([
      getDocs(query(collection(db, 'jobs'), where('lpo_id', '==', lpoId))),
      getDocs(query(collection(db, 'requests'), where('lpo_id', '==', lpoId))),
      getDocs(query(collection(db, 'scheduled_jobs'), where('lpo_id', '==', lpoId)))
    ]);

    const activeJobsToday: any[] = [];
    const scheduledJobs: any[] = [];

    // 1. Check jobs under this LPO
    jobsSnap.docs.forEach(docSnap => {
      const job: any = { id: docSnap.id, ...docSnap.data() };
      const isFinished = ['completed', 'cancelled', 'rejected'].includes(job.status);
      if (!isFinished) {
        if (job.date === today) {
          activeJobsToday.push({ ...job, source: 'job' });
        } else if (job.date > today) {
          scheduledJobs.push({ ...job, source: 'future-job' });
        }
      }
    });

    // 2. Check requests under this LPO
    reqsSnap.docs.forEach(docSnap => {
      const req: any = { id: docSnap.id, ...docSnap.data() };
      const isFinished = ['cancelled', 'rejected'].includes(req.status);
      if (!isFinished) {
        if (req.date === today) {
          activeJobsToday.push({ ...req, source: 'request' });
        } else if (req.date > today) {
          scheduledJobs.push({ ...req, source: 'future-request' });
        }
      }
    });

    // 3. Check recurring schedules under this LPO
    schedSnap.docs.forEach(docSnap => {
      const sched: any = { id: docSnap.id, ...docSnap.data() };
      if (!isScheduleFinished(sched)) {
        scheduledJobs.push({ ...sched, source: 'recurring-schedule' });
      }
    });

    const canProceed = activeJobsToday.length === 0 && scheduledJobs.length === 0;
    let reason: string | undefined;

    if (!canProceed) {
      const reasons: string[] = [];
      if (activeJobsToday.length > 0) {
        reasons.push(`${activeJobsToday.length} active job(s) for today`);
      }
      if (scheduledJobs.length > 0) {
        reasons.push(`${scheduledJobs.length} scheduled job(s) or recurring schedule(s)`);
      }
      reason = `This LPO facility has ${reasons.join(' and ')}.`;
    }

    return {
      canProceed,
      activeJobsToday,
      scheduledJobs,
      reason
    };
  } catch (err) {
    console.error('Error validating LPO active/scheduled jobs:', err);
    throw err;
  }
}

/**
 * Permanently deletes a subcustomer document and all nested customer notes
 * from the database under `lpo/{lpoId}/customers/{customerId}`.
 * Enforces business rules: blocks if active jobs for today or scheduled jobs exist.
 */
export async function deleteSubcustomerFromDatabase(
  lpoId: string, 
  customerId: string,
  customerData?: any
): Promise<void> {
  if (!lpoId || !customerId) {
    throw new Error('Both LPO ID and Customer ID are required to delete a subcustomer.');
  }

  // Pre-deletion rule verification
  let custData = customerData;
  if (!custData) {
    try {
      const snap = await getDoc(doc(db, `lpo/${lpoId}/customers`, customerId));
      custData = snap.exists() ? { id: customerId, ...snap.data() } : { id: customerId };
    } catch {
      custData = { id: customerId };
    }
  }

  const check = await checkSubcustomerCanBeModified(lpoId, custData);
  if (!check.canProceed) {
    throw new Error(`Cannot delete subcustomer: ${check.reason}. All active and scheduled jobs must be completed or cancelled first.`);
  }

  // 1. Delete all nested notes for this customer
  try {
    const notesRef = collection(db, `lpo/${lpoId}/customers/${customerId}/notes`);
    const notesSnap = await getDocs(notesRef);
    if (!notesSnap.empty) {
      const batch = writeBatch(db);
      notesSnap.docs.forEach((noteDoc) => {
        batch.delete(noteDoc.ref);
      });
      await batch.commit();
    }
  } catch (notesErr) {
    console.warn(`Warning deleting customer notes for ${customerId}:`, notesErr);
  }

  // 2. Delete the customer document itself
  const customerRef = doc(db, `lpo/${lpoId}/customers`, customerId);
  await deleteDoc(customerRef);
}

/**
 * Queries the database to discover what records are currently linked
 * to an LPO before deletion (subcustomers, assigned users, requests).
 */
export async function getLpoDeletionImpact(lpoId: string): Promise<LpoDeletionImpact> {
  if (!lpoId) {
    return { customersCount: 0, usersCount: 0, requestsCount: 0 };
  }

  try {
    const [customersSnap, usersSnap, requestsSnap] = await Promise.all([
      getDocs(collection(db, `lpo/${lpoId}/customers`)),
      getDocs(query(collection(db, 'users'), where('lpo_id', '==', lpoId))),
      getDocs(query(collection(db, 'requests'), where('lpo_id', '==', lpoId)))
    ]);

    return {
      customersCount: customersSnap.size,
      usersCount: usersSnap.size,
      requestsCount: requestsSnap.size
    };
  } catch (err) {
    console.error('Error fetching LPO deletion impact:', err);
    return { customersCount: 0, usersCount: 0, requestsCount: 0 };
  }
}

/**
 * Permanently deletes an LPO and cascades cleanup to:
 * 1. All subcustomers and their notes under `lpo/{lpoId}/customers`
 * 2. Unlinks assigned users in the `users` collection by clearing their `lpo_id`
 * 3. Deletes the main LPO document `lpo/{lpoId}`
 * Enforces business rules: blocks if any active jobs for today or scheduled jobs exist.
 */
export async function deleteLpoFromDatabase(lpoId: string): Promise<{
  deletedCustomersCount: number;
  unlinkedUsersCount: number;
}> {
  if (!lpoId) {
    throw new Error('LPO ID is required to delete an LPO facility.');
  }

  // Pre-deletion rule verification
  const check = await checkLpoCanBeDeleted(lpoId);
  if (!check.canProceed) {
    throw new Error(`Cannot delete LPO: ${check.reason}. No subcustomers or LPO operations should have active or scheduled jobs.`);
  }

  // 1. Fetch and delete all subcustomers and their notes
  const customersRef = collection(db, `lpo/${lpoId}/customers`);
  const customersSnap = await getDocs(customersRef);
  const deletedCustomersCount = customersSnap.size;

  for (const customerDoc of customersSnap.docs) {
    const custId = customerDoc.id;
    try {
      const notesRef = collection(db, `lpo/${lpoId}/customers/${custId}/notes`);
      const notesSnap = await getDocs(notesRef);
      if (!notesSnap.empty) {
        const notesBatch = writeBatch(db);
        notesSnap.docs.forEach((nDoc) => notesBatch.delete(nDoc.ref));
        await notesBatch.commit();
      }
    } catch (noteErr) {
      console.warn(`Warning deleting notes for customer ${custId}:`, noteErr);
    }

    await deleteDoc(customerDoc.ref);
  }

  // 2. Unlink any user accounts assigned to this LPO
  const usersRef = collection(db, 'users');
  const usersSnap = await getDocs(query(usersRef, where('lpo_id', '==', lpoId)));
  const unlinkedUsersCount = usersSnap.size;

  if (!usersSnap.empty) {
    const userBatch = writeBatch(db);
    usersSnap.docs.forEach((uDoc) => {
      userBatch.update(uDoc.ref, { lpo_id: '' });
    });
    await userBatch.commit();
  }

  // 3. Delete the parent LPO document
  const lpoRef = doc(db, 'lpo', lpoId);
  await deleteDoc(lpoRef);

  return {
    deletedCustomersCount,
    unlinkedUsersCount
  };
}
