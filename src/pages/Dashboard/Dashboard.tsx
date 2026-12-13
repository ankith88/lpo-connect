import React, { useEffect, useState } from 'react';
import { 
  Search, 
  RotateCcw, 
  Trash2, 
  ArrowRightLeft,
  ArrowRight,
  ArrowLeft,
  Calendar,
  Layers,
  Plus,
  RefreshCw,
  Clock,
  MapPin,
  MessageSquare,
  Download,
  X,
  XCircle,
  ChevronDown,
  ChevronUp,
  MoreHorizontal,
  CheckCircle2,
  User,
  Mail,
  Phone,
  Repeat,
  Copy,
  AlertCircle,
  Camera,
  Upload,
  Eye
} from 'lucide-react';
import LoadingScreen from '../../components/LoadingScreen';
import SupportEmailModal from '../../components/SupportEmailModal';
import CancelJobModal from '../../components/CancelJobModal';
import PodModal from '../../components/PodModal';
import { collection, query, where, getDocs, deleteDoc, doc, updateDoc, orderBy, arrayUnion, addDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { useLpo } from '../../context/LpoContext';
import { formatDateForInput, parseLocalDate } from '../../utils/scheduling';
import { sortStops } from '../../utils/stops';
import CustomDatePicker from '../../components/CustomDatePicker';
import CustomSelect from '../../components/CustomSelect';


const Dashboard: React.FC = () => {
  const { user, lpo, isAdmin, isRealAdmin, isImpersonating, userData, selectedLpoIds, setSelectedLpoIds, allLpos } = useLpo();
  const SUPER_ADMIN_ID = 'lwOQ8j5MSIdOiyR0VZ1zEvfpx7A3';
  const isPrivilegedUser = isAdmin || isRealAdmin || userData?.role === 'admin' || userData?.role === 'superadmin' || user?.uid === SUPER_ADMIN_ID || userData?.uid === SUPER_ADMIN_ID;
  const today = formatDateForInput(new Date());

  const isUnperformedJob = (job: any) => {
    if (!job) return false;
    return (
      job.status === 'unperformed' ||
      (job.date < today &&
        job.status !== 'completed' &&
        job.status !== 'cancelled' &&
        job.status !== 'rejected' &&
        job.status !== 'pending' &&
        job.status !== 'new-time-proposed' &&
        job.status !== 'awaiting-activation')
    );
  };

  const [jobs, setJobs] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [customerDetailsMap, setCustomerDetailsMap] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [activeTab, setActiveTab] = useState<'pending' | 'expired-requests' | 'upcoming' | 'in-progress' | 'history' | 'declined' | 'cancelled'>('in-progress');
  const [serviceFilter, setServiceFilter] = useState<string[]>(['all']);
  const [statusFilter, setStatusFilter] = useState<string[]>(['all']);
  const [expandedJobIds, setExpandedJobIds] = useState<Set<string>>(new Set());
  
  const [isCommModalOpen, setIsCommModalOpen] = useState(false);
  const [selectedJobForComm, setSelectedJobForComm] = useState<any>(null);

  const getLpoName = (id: string) => {
    return allLpos.find(l => l.id === id)?.name || 'Unknown LPO';
  };

  const parseZeeDetails = (detailString: string) => {
    const [name, email, mobile] = detailString.split(',');
    return { 
      name: name?.trim() || 'Unknown Zee', 
      email: email?.trim() || '', 
      mobile: mobile?.trim() || '' 
    };
  };
  const [commMessage, setCommMessage] = useState('');
  const [isSending, setIsSending] = useState(false);
  
  // Support Email Modal State
  const [isSupportModalOpen, setIsSupportModalOpen] = useState(false);
  const [supportJobId, setSupportJobId] = useState('');
  const [supportMetadata, setSupportMetadata] = useState<any>(null);

  // Cancellation Modal State
  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [selectedJobForCancel, setSelectedJobForCancel] = useState<any>(null);

  // NetSuite Sync & History Recreation State
  const [syncingJobIds, setSyncingJobIds] = useState<Set<string>>(new Set());
  const [recreatingJobIds, setRecreatingJobIds] = useState<Set<string>>(new Set());

  // Proof of Delivery (POD) State
  const [isPodModalOpen, setIsPodModalOpen] = useState(false);
  const [selectedJobForPod, setSelectedJobForPod] = useState<any>(null);
  const [podModalMode, setPodModalMode] = useState<'upload' | 'view'>('view');
  const [podInitialPhotoIndex, setPodInitialPhotoIndex] = useState<number>(0);

  const handleOpenPod = (job: any, mode: 'upload' | 'view' = 'view', photoIndex: number = 0) => {
    setSelectedJobForPod(job);
    setPodModalMode(mode);
    setPodInitialPhotoIndex(photoIndex);
    setIsPodModalOpen(true);
  };

  const handlePodSuccess = (updatedJob: any) => {
    if (!updatedJob || !updatedJob.id) return;
    setJobs(prevJobs => prevJobs.map(j => j.id === updatedJob.id ? { ...j, ...updatedJob } : j));
    setRequests(prevReqs => prevReqs.map(r => r.id === updatedJob.id ? { ...r, ...updatedJob } : r));
    if (selectedJobForPod?.id === updatedJob.id) {
      setSelectedJobForPod({ ...selectedJobForPod, ...updatedJob });
    }
  };

  const toggleExpand = (jobId: string) => {

    const newExpanded = new Set(expandedJobIds);
    if (newExpanded.has(jobId)) {
      newExpanded.delete(jobId);
    } else {
      newExpanded.add(jobId);
    }
    setExpandedJobIds(newExpanded);
  };

  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      try {
        let jobsBaseQ = collection(db, 'jobs');
        let reqBaseQ = collection(db, 'requests');

        let jobsConstraints: any[] = [orderBy('createdAt', 'desc')];
        let reqConstraints: any[] = [orderBy('createdAt', 'desc')];

        const isFilteredByLpo = !selectedLpoIds.includes('all') && selectedLpoIds.length > 0;
        if (isFilteredByLpo) {
          if (selectedLpoIds.length === 1) {
            jobsConstraints.unshift(where('lpo_id', '==', selectedLpoIds[0]));
            reqConstraints.unshift(where('lpo_id', '==', selectedLpoIds[0]));
          } else {
            jobsConstraints.unshift(where('lpo_id', 'in', selectedLpoIds.slice(0, 30)));
            reqConstraints.unshift(where('lpo_id', 'in', selectedLpoIds.slice(0, 30)));
          }
        }

        // Fetch Jobs
        const jobsQ = query(jobsBaseQ, ...jobsConstraints);
        const jobsSnapshot = await getDocs(jobsQ);
        setJobs(jobsSnapshot.docs.map(doc => ({ ...doc.data() as any, id: doc.id })));

        // Fetch Requests
        const reqQ = query(reqBaseQ, ...reqConstraints);
        const reqSnapshot = await getDocs(reqQ);
        setRequests(reqSnapshot.docs.map(doc => ({ ...doc.data() as any, id: doc.id })));

        // Fetch Schedules
        let schedBaseQ = collection(db, 'scheduled_jobs');
        let schedQ: any = schedBaseQ;
        if (isFilteredByLpo) {
          if (selectedLpoIds.length === 1) {
            schedQ = query(schedBaseQ, where('lpo_id', '==', selectedLpoIds[0]));
          } else {
            schedQ = query(schedBaseQ, where('lpo_id', 'in', selectedLpoIds.slice(0, 30)));
          }
        }
        const schedSnapshot = await getDocs(schedQ);
        const allFetchedSchedules = schedSnapshot.docs.map(doc => ({ ...doc.data() as any, id: doc.id }));
        setSchedules(allFetchedSchedules);

        // Fetch Customer Details for Linked Zee Info
        const allFetchedJobs = jobsSnapshot.docs.map(doc => ({ ...doc.data() as any, id: doc.id }));
        const allFetchedRequests = reqSnapshot.docs.map(doc => ({ ...doc.data() as any, id: doc.id }));
        
        const lpoIds = new Set<string>();
        if (isFilteredByLpo) {
          selectedLpoIds.forEach(id => lpoIds.add(id));
        } else {
          allFetchedJobs.forEach(j => lpoIds.add(j.lpo_id));
          allFetchedRequests.forEach(r => lpoIds.add(r.lpo_id));
        }

        const custMap: Record<string, any> = {};
        for (const lpoId of lpoIds) {
          try {
            const custQ = query(collection(db, `lpo/${lpoId}/customers`));
            const custSnap = await getDocs(custQ);
            custSnap.docs.forEach(doc => {
              const data = doc.data();
              const companyName = data.companyName || data.company_name;
              if (companyName) {
                custMap[`${lpoId}_${companyName}`] = data;
              }
            });
          } catch (err) {
            console.error(`Error fetching customers for LPO ${lpoId}:`, err);
          }
        }
        setCustomerDetailsMap(custMap);
        setJobs(allFetchedJobs);
        setRequests(allFetchedRequests);

      } catch (error) {
        console.error("Error fetching data:", error);
        // Fallback for missing indexes
        let jobsBaseQ = collection(db, 'jobs');
        let reqBaseQ = collection(db, 'requests');
        
        const isFilteredByLpo = !selectedLpoIds.includes('all') && selectedLpoIds.length > 0;
        let jobsQ: any = jobsBaseQ;
        let reqQ: any = reqBaseQ;
        let schedQ: any = collection(db, 'scheduled_jobs');

        if (isFilteredByLpo) {
          if (selectedLpoIds.length === 1) {
            jobsQ = query(jobsBaseQ, where('lpo_id', '==', selectedLpoIds[0]));
            reqQ = query(reqBaseQ, where('lpo_id', '==', selectedLpoIds[0]));
            schedQ = query(collection(db, 'scheduled_jobs'), where('lpo_id', '==', selectedLpoIds[0]));
          } else {
            jobsQ = query(jobsBaseQ, where('lpo_id', 'in', selectedLpoIds.slice(0, 30)));
            reqQ = query(reqBaseQ, where('lpo_id', 'in', selectedLpoIds.slice(0, 30)));
            schedQ = query(collection(db, 'scheduled_jobs'), where('lpo_id', 'in', selectedLpoIds.slice(0, 30)));
          }
        }

        const jobsSnapshot = await getDocs(jobsQ);
        setJobs(jobsSnapshot.docs.map(doc => ({ ...doc.data() as any, id: doc.id })));
        
        const reqSnapshot = await getDocs(reqQ);
        setRequests(reqSnapshot.docs.map(doc => ({ ...doc.data() as any, id: doc.id })));

        const schedSnapshot = await getDocs(schedQ);
        setSchedules(schedSnapshot.docs.map(doc => ({ ...doc.data() as any, id: doc.id })));

        // Fallback customer details fetching
        const fallBackLpoIds = new Set<string>();
        if (isFilteredByLpo) {
          selectedLpoIds.forEach(id => fallBackLpoIds.add(id));
        } else {
          jobsSnapshot.docs.forEach(doc => fallBackLpoIds.add((doc.data() as any).lpo_id));
          reqSnapshot.docs.forEach(doc => fallBackLpoIds.add((doc.data() as any).lpo_id));
        }

        const fallBackCustMap: Record<string, any> = {};
        for (const lpoId of fallBackLpoIds) {
          try {
            const custQ = query(collection(db, `lpo/${lpoId}/customers`));
            const custSnap = await getDocs(custQ);
            custSnap.docs.forEach(doc => {
              const data = doc.data() as any;
              const companyName = data.companyName || data.company_name;
              if (companyName) fallBackCustMap[`${lpoId}_${companyName}`] = data;
            });
          } catch (e) {}
        }
        setCustomerDetailsMap(fallBackCustMap);
      } finally {
        setLoading(false);
      }
    };

    if (lpo || isPrivilegedUser) {
      fetchData();
    }
  }, [lpo, isPrivilegedUser, selectedLpoIds]);

  const handleCommunication = (job: any) => {
    setSelectedJobForComm(job);
    setIsCommModalOpen(true);
    setCommMessage('');
  };

  const submitCommunication = async () => {
    if (!commMessage.trim()) {
      alert("Please enter a message.");
      return;
    }

    setIsSending(true);
    const job = selectedJobForComm;
    const NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2535&deploy=1&compid=1048144&ns-at=AAEJ7tMQeYW40giJlU7O2McXMAA-MKOcrvoW29VOHNRcMiaQ7AM";
    
    const params = new URLSearchParams({
      document_id: job.id,
      appJobGroupId: job.appJobGroupId || "",
      lpo_id: job.lpo_id || "",
      netsuiteCustomerId: job.netsuiteCustomerId || "",
      message: commMessage
    });

    try {
      console.log(`Triggering NetSuite Communication for job ${job.id} with message: ${commMessage}`);
      const response = await fetch(`${NETSUITE_API}&${params.toString()}`);
      const data = await response.json();
      console.log("NetSuite Communication Response:", data);
      alert("Message sent to operator successfully.");
      setIsCommModalOpen(false);
      setCommMessage('');
    } catch (err) {
      console.error("NetSuite Communication Error:", err);
      alert("Failed to send message. Please try again.");
    } finally {
      setIsSending(false);
    }
  };

  const handleSyncJobNetSuite = async (job: any) => {
    if (!job || !job.id) return;

    const lpoId = job.lpo_id || lpo?.id;
    if (!lpoId) {
      alert("Cannot sync: Missing LPO ID.");
      return;
    }

    const netsuiteCustomerId = job.netsuiteCustomerId || job.customer?.netsuiteId || "";
    let currentAcceptedCustId = job.jobAcceptedCustInternalId || "";
    let currentServiceInternalId = job.serviceInternalId || "";

    // Fallback ID lookup from customer cache if needed
    if (!currentServiceInternalId && customerDetailsMap[`${lpoId}_${job.customer?.company}`]) {
      const c = customerDetailsMap[`${lpoId}_${job.customer?.company}`];
      if (job.service === 'lpo-to-site') {
        currentServiceInternalId = c.lpoServiceAMPOInternalID || '';
      } else if (job.service === 'site-to-lpo') {
        currentServiceInternalId = c.lpoServicePMPOInternalID || '';
      } else if (job.service === 'round-trip') {
        currentServiceInternalId = c.lpoServiceAMPOPMPOInternalID || '';
      }
    }
    if (!currentAcceptedCustId && customerDetailsMap[`${lpoId}_${job.customer?.company}`]) {
      const c = customerDetailsMap[`${lpoId}_${job.customer?.company}`];
      currentAcceptedCustId = c.franchisee || c.companyId || '';
    }

    setSyncingJobIds(prev => new Set(prev).add(job.id));

    try {
      // Step 1: Script 2536 - ID Confirmation / Retrieval
      const SECOND_NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2536&deploy=1&compid=1048144&ns-at=AAEJ7tMQhaB4QYR7Pw-EtSlrxcIMl2il8br6cxfmm6xmf7VP-1w";
      
      const params2536 = new URLSearchParams({
        job_id: job.id,
        lpo_id: lpoId,
        customer_id: netsuiteCustomerId,
        email: job.customer?.email || "",
        firstName: job.customer?.firstName || "",
        service: job.service || "",
        date: job.date || "null",
        frequency: (job.jobType === 'scheduled' || job.jobType === 'scheduled_instance') ? (job.frequency?.join(',') || "null") : "null",
        zee_id: currentAcceptedCustId
      });

      console.log("Triggering NetSuite Confirmation (2536) for job:", job.id, Object.fromEntries(params2536));

      try {
        const res2536 = await fetch(`${SECOND_NETSUITE_API}&${params2536.toString()}`);
        const data2536 = await res2536.json();
        console.log("NetSuite Confirmation (2536) Response:", data2536);

        if (data2536.jobAcceptedCustInternalId) {
          currentAcceptedCustId = data2536.jobAcceptedCustInternalId;
        }
        if (data2536.serviceInternalId) {
          currentServiceInternalId = data2536.serviceInternalId;
        }
      } catch (err) {
        console.warn("NetSuite Confirmation (2536) warning:", err);
      }

      // Step 2: Script 2529 - Job Sync
      const NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2529&deploy=1&compid=1048144&ns-at=AAEJ7tMQUHvAyCn2ri9BfAPTI9fsSABUWunIfqrEj4J_2hC-e3o";

      const params2529 = new URLSearchParams({
        job_id: job.id,
        billing: job.billing || "",
        customer_id: netsuiteCustomerId,
        accepted_cust_id: currentAcceptedCustId,
        jobAcceptedCustInternalId: currentAcceptedCustId,
        instructions: job.customer?.instructions || "",
        job_type: job.jobType || "",
        lpo_id: lpoId,
        request_id: job.originalRequestId || job.id,
        preferred_time: job.preferredTime || "",
        service_name: job.service || "null",
        service_internal_id: currentServiceInternalId || "null",
        date: job.date || "null",
        address2: job.customer?.address2 || ""
      });

      console.log("Triggering NetSuite Job Sync (2529) for job:", job.id, Object.fromEntries(params2529));

      const res2529 = await fetch(`${NETSUITE_API}&${params2529.toString()}`);
      const data2529 = await res2529.json();
      console.log("NetSuite Sync (2529) Response:", data2529);

      // Step 3: Update Firestore job document
      const updates: any = {
        syncedWithNetSuite: true,
        syncedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };
      if (currentAcceptedCustId) updates.jobAcceptedCustInternalId = currentAcceptedCustId;
      if (currentServiceInternalId) updates.serviceInternalId = currentServiceInternalId;

      await updateDoc(doc(db, 'jobs', job.id), updates);

      // Update local state
      setJobs(prev => prev.map(j => j.id === job.id ? { ...j, ...updates, syncedWithNetSuite: true } : j));
      
      alert(`Job successfully synced with NetSuite!${data2529?.message ? ` (${data2529.message})` : ''}`);
    } catch (error: any) {
      console.error("NetSuite Sync Error:", error);
      alert(`Failed to sync job with NetSuite: ${error.message || 'Network error'}`);
    } finally {
      setSyncingJobIds(prev => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
    }
  };

  const handleRecreateJobForToday = async (sourceJob: any) => {
    if (!sourceJob) return;

    const isAlreadyRecreated = Boolean(sourceJob.recreatedToJobId || sourceJob.recreatedToDate === today);
    const confirmMessage = isAlreadyRecreated
      ? `This unperformed job was already recreated for today (${sourceJob.recreatedToDate || today}). Are you sure you want to recreate it again?`
      : `Are you sure you want to recreate this unperformed job for today (${today})?`;

    if (!window.confirm(confirmMessage)) {
      return;
    }

    setRecreatingJobIds(prev => new Set(prev).add(sourceJob.id));
    try {
      const lpoId = sourceJob.lpo_id || sourceJob.lpoId || sourceJob.customer?.lpo_id || sourceJob.customer?.lpoId || lpo?.id || selectedLpoIds.find((id: string) => id !== 'all');
      if (!lpoId) throw new Error("Missing LPO ID for job recreation");

      // Reset stops to pending status and strip previous completion metadata
      const resetStops = (sourceJob.stops || []).map((stop: any) => {
        const { completedAt, completedBy, driverName, signature, photos, ...rest } = stop;
        return {
          ...rest,
          status: 'pending'
        };
      });

      const newJobPayload: any = {
        customer: sourceJob.customer || {},
        service: sourceJob.service,
        billing: sourceJob.billing,
        date: today,
        status: 'awaiting-driver',
        jobType: sourceJob.jobType === 'scheduled_instance' || sourceJob.jobType === 'scheduled' ? 'scheduled_instance' : 'one-off',
        stops: resetStops,
        lpo_id: lpoId,
        timeConstraintType: sourceJob.timeConstraintType || 'AFTER',
        preferredTime: sourceJob.preferredTime || '',
        tentativeTime: sourceJob.tentativeTime || '',
        serviceInternalId: sourceJob.serviceInternalId || null,
        serviceRate: sourceJob.serviceRate || null,
        jobAcceptedCustInternalId: sourceJob.jobAcceptedCustInternalId || null,
        netsuiteCustomerId: sourceJob.netsuiteCustomerId || sourceJob.customer?.netsuiteId || null,
        originalRequestId: sourceJob.originalRequestId || (sourceJob.status ? sourceJob.id : null),
        scheduledJobId: sourceJob.scheduledJobId || null,
        instructions: sourceJob.instructions || '',
        driverInstructions: sourceJob.driverInstructions || '',
        notes: sourceJob.notes || '',
        reference: sourceJob.reference || '',
        frequency: sourceJob.frequency || '',
        recreatedFromJobId: sourceJob.id,
        recreatedFromDate: sourceJob.date,
        recreatedAt: serverTimestamp(),
        recreatedByName: userData ? `${userData.first_name || ''} ${userData.last_name || ''}`.trim() || userData.email : 'Admin',
        recreatedByRole: userData?.role || 'admin',
        syncedWithNetSuite: false,
        operatorNetSuiteId: null,
        operatorName: null,
        operatorEmail: null,
        operatorPhone: null,
        createdAt: serverTimestamp()
      };

      const docRef = await addDoc(collection(db, 'jobs'), newJobPayload);
      const createdJob = { ...newJobPayload, id: docRef.id, createdAt: new Date() };

      // Update source document in Firestore with link to recreated job
      const sourceCol = jobs.some(j => j.id === sourceJob.id) ? 'jobs' : 'requests';
      try {
        await updateDoc(doc(db, sourceCol, sourceJob.id), {
          recreatedToJobId: docRef.id,
          recreatedToDate: today,
          recreatedForTodayAt: serverTimestamp(),
          recreatedByName: userData ? `${userData.first_name || ''} ${userData.last_name || ''}`.trim() || userData.email : 'Admin',
          recreatedByRole: userData?.role || 'admin'
        });
      } catch (updateErr) {
        console.warn("Could not update source job with recreation link:", updateErr);
      }

      // Update local state with the new job and updated source job
      setJobs(prev => [
        createdJob,
        ...prev.map(j => j.id === sourceJob.id ? { ...j, recreatedToJobId: docRef.id, recreatedToDate: today } : j)
      ]);
      setRequests(prev => prev.map(r => r.id === sourceJob.id ? { ...r, recreatedToJobId: docRef.id, recreatedToDate: today } : r));

      const shouldSync = window.confirm(`Job successfully recreated for today! (Job ID: ${docRef.id})\n\nWould you like to sync this job with NetSuite now?`);
      if (shouldSync) {
        await handleSyncJobNetSuite(createdJob);
      }

      // Switch to Active Today tab to show the recreated job
      setActiveTab('in-progress');
    } catch (err: any) {
      console.error("Error recreating job for today:", err);
      alert(`Failed to recreate job: ${err.message || 'Unknown error'}`);
    } finally {
      setRecreatingJobIds(prev => {
        const next = new Set(prev);
        next.delete(sourceJob.id);
        return next;
      });
    }
  };

  // Projections are now managed exclusively in the Schedules page calendar
  const projectedJobs: any[] = [];

  // Global Filter Function
  const applyGlobalFilters = (item: any) => {
    const matchesSearch = (item.customer?.company || '').toLowerCase().includes(searchTerm.toLowerCase()) || 
                         (item.customer?.address || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
                         (item.id || '').toLowerCase().includes(searchTerm.toLowerCase());
    const matchesService = serviceFilter.includes('all') || serviceFilter.includes(item.service);
    const matchesDate = !dateFilter || item.date === dateFilter;
    const matchesStatus = statusFilter.includes('all') || statusFilter.includes(item.status) || (statusFilter.includes('unperformed') && isUnperformedJob(item));
    return matchesSearch && matchesService && matchesDate && matchesStatus;
  };

  const globalFilteredJobs = jobs.filter(applyGlobalFilters);
  const globalFilteredRequests = requests.filter(applyGlobalFilters);

  // Define source based on tab
  const source = (activeTab === 'pending' || activeTab === 'expired-requests' || activeTab === 'declined' || activeTab === 'cancelled') 
    ? (activeTab === 'cancelled' ? [...globalFilteredRequests, ...globalFilteredJobs] : globalFilteredRequests)
    : (activeTab === 'history' ? [...globalFilteredJobs, ...globalFilteredRequests] : (activeTab === 'upcoming' ? [...globalFilteredJobs, ...projectedJobs] : globalFilteredJobs));

  const filteredJobs = source.filter(j => {
    const checkTab = (tab: string) => {
      switch (tab) {
        case 'pending':
          return (j.status === 'pending' || j.status === 'new-time-proposed' || j.status === 'awaiting-activation') && j.date >= today; 
        case 'expired-requests':
          return (j.status === 'pending' || j.status === 'new-time-proposed' || j.status === 'awaiting-activation') && j.date < today; 
        case 'in-progress':
          return j.date === today && j.status !== 'cancelled' && j.status !== 'rejected';
        case 'upcoming':
          return j.date > today && j.status !== 'cancelled' && j.status !== 'rejected';
        case 'history':
          return j.date < today && j.status !== 'cancelled' && j.status !== 'rejected' && j.status !== 'pending' && j.status !== 'new-time-proposed' && j.status !== 'awaiting-activation';
        case 'declined':
          return j.status === 'rejected';
        case 'cancelled':
          return j.status === 'cancelled';
        default:
          return false;
      }
    };

    return checkTab(activeTab);
  });

  const groupedJobs = filteredJobs.reduce((acc: any[], job) => {
    const date = job.date;
    const existingGroup = acc.find(g => g.date === date);
    if (existingGroup) {
      existingGroup.jobs.push(job);
    } else {
      acc.push({ date, jobs: [job] });
    }
    return acc;
  }, []).sort((a, b) => {
    return (activeTab === 'history' || activeTab === 'expired-requests') ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
  });

  const exportJobsCSV = () => {
    const headers = ['Job ID', 'Customer', 'Address', 'Suburb', 'Service', 'Date', 'Billing', 'Status'];
    const rows = filteredJobs.map(j => [
      j.id,
      j.customer.company,
      j.customer.address,
      j.customer.suburb,
      j.service,
      j.date,
      j.billing,
      j.status
    ]);
    
    const csvContent = "data:text/csv;charset=utf-8," 
      + headers.join(",") + "\n"
      + rows.map(e => e.join(",")).join("\n");
      
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `jobs_export_${formatDateForInput(new Date())}.csv`);
    document.body.appendChild(link);
    link.click();
  };

  const handleRebook = (job: any) => {
    localStorage.setItem('rebook_draft', JSON.stringify(job));
    window.location.href = '/new-job?rebook=true';
  };

  const handleDelete = async (id: string) => {
    const job = jobs.find(j => j.id === id);
    
    // If job is awaiting-driver, open the cancellation modal
    if (job && job.status === 'awaiting-driver') {
      setSelectedJobForCancel(job);
      setIsCancelModalOpen(true);
      return;
    }

    if (job && (job.status === 'accepted' || job.status === 'in-progress' || job.status === 'completed')) {
      alert("This job has already been accepted and cannot be cancelled.");
      return;
    }

    if (window.confirm('Are you sure you want to cancel this job?')) {
      if (job) {
        const NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2533&deploy=1&compid=1048144&ns-at=AAEJ7tMQft1Dl2RVClm4B9TZr9MEKQ4mSl-fhRftfdOXMPsHlRI";
        
        const params = new URLSearchParams({
          job_id: id,
          request_id: job.originalRequestId || "",
          customer_id: job.netsuiteCustomerId || job.customer?.netsuiteId || "",
          lpo_id: job.lpo_id || ""
        });

        fetch(`${NETSUITE_API}&${params.toString()}`)
          .then(res => res.json())
          .then(data => console.log("NetSuite Job Cancellation Sync:", data))
          .catch(err => console.error("NetSuite Job Cancellation Error:", err));
      }
      
      await deleteDoc(doc(db, 'jobs', id));
      setJobs(jobs.filter(j => j.id !== id));
    }
  };

  const handleDeleteRequest = async (id: string) => {
    const request = requests.find(r => r.id === id);
    if (window.confirm('Are you sure you want to delete this job request?')) {
      if (request) {
        const NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2533&deploy=1&compid=1048144&ns-at=AAEJ7tMQft1Dl2RVClm4B9TZr9MEKQ4mSl-fhRftfdOXMPsHlRI";
        
        const params = new URLSearchParams({
          job_id: id,
          request_id: id,
          customer_id: request.netsuiteCustomerId || request.customer?.netsuiteId || "",
          lpo_id: request.lpo_id || ""
        });

        console.log("Syncing request deletion with NetSuite (2533)...", Object.fromEntries(params));
        
        fetch(`${NETSUITE_API}&${params.toString()}`)
          .then(res => res.json())
          .then(data => console.log("NetSuite Request Sync Response:", data))
          .catch(err => console.error("NetSuite Request Sync Error:", err));
      }

      await deleteDoc(doc(db, 'requests', id));
      setRequests(requests.filter(r => r.id !== id));
    }
  };

  const handleCancelRequest = async (id: string) => {
    const request = requests.find(r => r.id === id);
    if (!request) return;

    if (window.confirm("Are you sure you want to cancel this job request? This will remove all scheduled visits associated with it.")) {
      setLoading(true);
      try {
        const NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2533&deploy=1&compid=1048144&ns-at=AAEJ7tMQft1Dl2RVClm4B9TZr9MEKQ4mSl-fhRftfdOXMPsHlRI";
        
        // 1. Find and cancel all related jobs (instances)
        const jobsQ = query(collection(db, 'jobs'), where('originalRequestId', '==', id));
        const jobsSnap = await getDocs(jobsQ);
        
        for (const jobDoc of jobsSnap.docs) {
          const params = new URLSearchParams({
            job_id: jobDoc.id,
            request_id: id,
            customer_id: request.netsuiteCustomerId || request.customer?.netsuiteId || "",
            lpo_id: request.lpo_id || ""
          });

          await fetch(`${NETSUITE_API}&${params.toString()}`).catch(e => console.error("NetSuite Instance Cancel Error:", e));
          await deleteDoc(doc(db, 'jobs', jobDoc.id));
        }

        // 1.5. Ensure the request itself is synced as cancelled in NetSuite
        const requestParams = new URLSearchParams({
          job_id: id,
          request_id: id,
          customer_id: request.netsuiteCustomerId || request.customer?.netsuiteId || "",
          lpo_id: request.lpo_id || ""
        });
        console.log("Syncing request cancellation with NetSuite (2533)...", Object.fromEntries(requestParams));
        await fetch(`${NETSUITE_API}&${requestParams.toString()}`).catch(e => console.error("NetSuite Request Cancel Error:", e));

        // 2. Find and cancel related scheduled_jobs (templates)
        const schedQ = query(collection(db, 'scheduled_jobs'), where('originalRequestId', '==', id));
        const schedSnap = await getDocs(schedQ);
        
        for (const schedDoc of schedSnap.docs) {
          await deleteDoc(doc(db, 'scheduled_jobs', schedDoc.id));
        }

        // 3. Update the request document
        const sysMessage = {
          id: Date.now().toString(),
          sender: 'system',
          text: `Job cancelled by Admin.`,
          timestamp: new Date().toISOString()
        };

        await updateDoc(doc(db, 'requests', id), {
          status: 'cancelled',
          cancelledAt: new Date().toISOString(),
          cancelledBy: 'admin',
          cancelledByUserId: userData?.uid || 'unknown',
          cancelledByUserName: userData?.first_name || 'Admin',
          chat: arrayUnion(sysMessage)
        });

        // Update local state
        setRequests(requests.map(r => r.id === id ? { ...r, status: 'cancelled' } : r));

        alert("Job request cancelled successfully.");
      } catch (err) {
        console.error("Error cancelling job request:", err);
        alert("Failed to cancel job request. Please try again.");
      } finally {
        setLoading(false);
      }
    }
  };

  const handleUpdateStopStatus = async (jobId: string, stopIndex: number, newStatus: string) => {
    const job = (activeTab === 'pending' ? requests : jobs).find(j => j.id === jobId);
    if (!job) return;

    const updatedStops = [...(job.stops || [])];
    updatedStops[stopIndex] = { ...updatedStops[stopIndex], status: newStatus };

    // Calculate overall job status
    const allCompleted = updatedStops.every(s => s.status === 'completed');
    const anyCompleted = updatedStops.some(s => s.status === 'completed');
    
    let newJobStatus = job.status;
    if (allCompleted) {
      newJobStatus = 'completed';
    } else if (anyCompleted) {
      newJobStatus = 'in-progress';
    }

    try {
      const collectionName = (activeTab === 'pending') ? 'requests' : 'jobs';
      await updateDoc(doc(db, collectionName, jobId), {
        stops: updatedStops,
        status: newJobStatus,
        updatedAt: new Date()
      });
      
      if (collectionName === 'requests') {
        setRequests(requests.map(r => r.id === jobId ? { ...r, stops: updatedStops, status: newJobStatus } : r));
      } else {
        setJobs(jobs.map(j => j.id === jobId ? { ...j, stops: updatedStops, status: newJobStatus } : j));
      }
    } catch (err) {
      console.error("Error updating stop status:", err);
      alert("Failed to update status.");
    }
  };



  const handleEditRequest = (request: any) => {
    localStorage.setItem('edit_request_draft', JSON.stringify(request));
    window.location.href = `/new-job?edit=true&id=${request.id}`;
  };

  const getServiceIcon = (type: string) => {
    if (type === 'round-trip') return <ArrowRightLeft size={16} />;
    if (type === 'site-to-lpo') return <ArrowRight size={16} />;
    return <ArrowLeft size={16} />;
  };

  const getTabCount = (tabId: string) => {
    if (tabId === 'pending') return globalFilteredRequests.filter(r => (r.status === 'pending' || r.status === 'new-time-proposed' || r.status === 'awaiting-activation') && r.date >= today).length;
    if (tabId === 'expired-requests') return globalFilteredRequests.filter(r => (r.status === 'pending' || r.status === 'new-time-proposed' || r.status === 'awaiting-activation') && r.date < today).length;
    if (tabId === 'declined') return globalFilteredRequests.filter(r => r.status === 'rejected').length;
    if (tabId === 'cancelled') return globalFilteredRequests.filter(r => r.status === 'cancelled').length + globalFilteredJobs.filter(j => j.status === 'cancelled').length;
    
    if (tabId === 'history') {
      const isHistoryItem = (item: any) => item.date < today && item.status !== 'cancelled' && item.status !== 'rejected' && item.status !== 'pending' && item.status !== 'new-time-proposed' && item.status !== 'awaiting-activation';
      return globalFilteredJobs.filter(isHistoryItem).length + globalFilteredRequests.filter(isHistoryItem).length;
    }

    return globalFilteredJobs.filter(j => {
      if (tabId === 'in-progress') return j.date === today && j.status !== 'cancelled' && j.status !== 'rejected';
      if (tabId === 'upcoming') return j.date > today && j.status !== 'cancelled' && j.status !== 'rejected';
      return false;
    }).length;
  };

  const getRecurringCustomerCount = () => {
    const activeSchedules = schedules.filter(s => s.recurrenceStatus !== 'stopped');
    const uniqueCustomers = new Set(activeSchedules.map(s => s.customer.company)).size;
    return uniqueCustomers;
  };

  return (
    <div className="job-manager-premium">
      {/* Mesh Background */}
      <div className="mesh-bg">
        <div className="blob blob-1"></div>
        <div className="blob blob-2"></div>
      </div>

      <div className="content-container">
        <header className="page-header">
           <div className="header-left">
              <div className="title-area">
                <Layers className="header-icon" />
                <div>
                  <h1>Job Manager</h1>
                  <p>Centralized control for all your logistics tasks.</p>
                </div>
              </div>
           </div>
           <div className="header-right">
              <button onClick={() => window.location.href = '/new-job'} className="btn-premium-action" id="tour-new-job">
                <Plus size={20} />
                <span>BOOK NEW JOB</span>
              </button>
           </div>
        </header>

        <div className="dashboard-grid">
           {/* Stats Section */}
           <div className="stats-row">
               {[
                  { label: 'Active Jobs', value: globalFilteredJobs.filter(j => j.date === today && j.status !== 'completed' && j.status !== 'cancelled' && j.status !== 'rejected').length, icon: Calendar, color: 'var(--ink)' },
                  { label: 'Pending Requests', value: globalFilteredRequests.filter(r => (r.status === 'pending' || r.status === 'new-time-proposed' || r.status === 'awaiting-activation') && r.date >= today).length, icon: MessageSquare, color: 'var(--gold)' },
                  { label: 'Completed Jobs', value: globalFilteredJobs.filter(j => j.status === 'completed').length, icon: CheckCircle2, color: 'var(--ink)' }
               ].map((stat, i) => (
                <div key={i} className="stat-card glass">
                   <div className="stat-icon" style={{ background: `var(--cream-warm)`, color: stat.color }}>
                      <stat.icon size={20} />
                   </div>
                   <div className="stat-data">
                      <span className="stat-label">{stat.label}</span>
                      <span className="stat-value">{stat.value}</span>
                   </div>
                </div>
              ))}
           </div>

            {/* Controls Row */}
            <div className="controls-row">


              {/* Mobile Tabs Dropdown */}
              <div className="mobile-tabs-dropdown">
                <select 
                  value={activeTab} 
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'recurring') {
                      window.open('/schedules', '_blank');
                    } else {
                      setActiveTab(val as any);
                    }
                  }}
                  className="mobile-tab-select"
                >
                  {[
                    { id: 'pending', label: 'Pending Requests' },
                    { id: 'in-progress', label: 'Active Today' },
                    { id: 'upcoming', label: 'Future One-Off' },
                    { id: 'history', label: 'History' },
                    { id: 'expired-requests', label: 'Expired Requests' },
                    { id: 'declined', label: 'Declined' },
                    { id: 'cancelled', label: 'Cancelled' },
                    { id: 'recurring', label: 'Recurring Schedules' }
                  ].map(tab => (
                    <option key={tab.id} value={tab.id}>
                      {tab.label} {tab.id === 'recurring' ? `(${getRecurringCustomerCount()})` : `(${getTabCount(tab.id)})`}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Filter Bar */}
            <div className="glass-card filter-bar" id="tour-filters">
              <div className="search-pill">
                <Search size={18} />
                <input 
                  type="text" 
                  placeholder="Search company, address or Job ID..." 
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
                <div className="filter-actions">
                   {isAdmin && !isImpersonating && (
                     <CustomSelect 
                       value={selectedLpoIds}
                       onChange={(val) => setSelectedLpoIds(val)}
                       options={[
                          { value: 'all', label: 'All LPOs', icon: <MapPin size={14} /> },
                          ...allLpos.map(l => ({ value: l.id, label: l.name || l.id, icon: <MapPin size={14} /> }))
                       ]}
                       className="lpo-select-custom"
                       multiple={true}
                     />
                   )}
                   <div className="custom-filter-date" style={{ position: 'relative', zIndex: 10 }}>
                     <CustomDatePicker 
                       value={dateFilter}
                       onChange={(val) => setDateFilter(val)}
                       placeholder="All Dates"
                     />
                   </div>
                    <CustomSelect 
                      value={serviceFilter}
                      onChange={(val) => setServiceFilter(val)}
                      options={[
                        { value: 'all', label: 'All Services' },
                        { value: 'site-to-lpo', label: 'Site ➔ LPO' },
                        { value: 'lpo-to-site', label: 'LPO ➔ Site' },
                        { value: 'round-trip', label: 'Round Trip' }
                      ]}
                      className="service-select-custom"
                      multiple={true}
                    />
                    <CustomSelect 
                      value={statusFilter}
                      onChange={(val) => setStatusFilter(val)}
                      options={[
                        { value: 'all', label: 'All Statuses' },
                        { value: 'pending', label: 'Pending' },
                        { value: 'accepted', label: 'Accepted' },
                        { value: 'awaiting-driver', label: 'Awaiting Driver' },
                        { value: 'in-progress', label: 'In Progress' },
                        { value: 'completed', label: 'Completed' },
                        { value: 'unperformed', label: 'Unperformed' },
                        { value: 'rejected', label: 'Rejected' },
                        { value: 'cancelled', label: 'Cancelled' }
                      ]}
                      className="status-select-custom"
                      multiple={true}
                    />
                  <button className="btn-secondary-glass" onClick={() => window.location.reload()}><RefreshCw size={18} /></button>
                  <button className="btn-secondary-glass icon-only" onClick={exportJobsCSV} title="Export Jobs">
                    <Download size={18} />
                  </button>
               </div>
            </div>

            {/* Logistics Timeline */}
            <div className="dashboard-layout-with-sidebar">
              <aside className="dashboard-sidebar desktop-only">
                <h3 className="sidebar-title">VIEWS</h3>
                <nav className="vertical-tabs" id="tour-tabs">
                  {[
                    { id: 'pending', label: 'Pending Requests', icon: MessageSquare },
                    { id: 'in-progress', label: 'Active Today', icon: Clock },
                    { id: 'upcoming', label: 'Future One-Off', icon: Calendar },
                    { id: 'recurring', label: 'Recurring Schedules', icon: Repeat, external: true },
                    { type: 'separator' },
                    { id: 'history', label: 'History', icon: RotateCcw },
                    { id: 'expired-requests', label: 'Expired Requests', icon: AlertCircle },
                    { id: 'declined', label: 'Declined', icon: XCircle },
                    { id: 'cancelled', label: 'Cancelled', icon: XCircle },
                  ].map((tab: any, idx) => (
                    tab.type === 'separator' ? (
                      <div key={`sep-${idx}`} className="sidebar-separator" />
                    ) : (
                      <button 
                        key={tab.id}
                        className={`vertical-tab-btn ${tab.external ? '' : (activeTab === tab.id ? 'active' : '')}`}
                        onClick={() => {
                          if (tab.external) {
                            window.open('/schedules', '_blank');
                          } else {
                            setActiveTab(tab.id as any);
                          }
                        }}
                      >
                        <tab.icon size={18} strokeWidth={1.5} />
                        <span>{tab.label}</span>
                        <span className="count-badge">
                          {tab.id === 'recurring' ? getRecurringCustomerCount() : getTabCount(tab.id)}
                        </span>
                      </button>
                    )
                  ))}
                </nav>
              </aside>

              <div className="timeline-container">
               {loading ? (
                 <LoadingScreen fullScreen={false} message="Syncing Manifest" />
               ) : groupedJobs.length === 0 ? (
                 <div className="glass-card empty-state">
                   <div className="empty-icon"><Layers size={48} /></div>
                   <h3>No Active Jobs Found</h3>
                   <p>Your manifest is currently empty. Start by booking a new job.</p>
                   <button onClick={() => window.location.href = '/new-job'} className="btn-primary-glass">
                     BOOK YOUR FIRST JOB
                   </button>
                 </div>
               ) : (
                 <div className="timeline-manifest">
                   <div className="timeline-rail"></div>
                   
                   {groupedJobs.map((group) => (
                     <div key={group.date} className="timeline-group">
                        <div className="date-separator">
                           <div className="separator-line"></div>
                           <div className="date-badge glass">
                              <Calendar size={14} />
                              <span>{parseLocalDate(group.date).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short' })}</span>
                           </div>
                           <div className="separator-line"></div>
                        </div>

                        {group.jobs.map((job: any) => (
                          <div key={job.id} className="timeline-item">
                             <div className="timeline-node">
                                <div className={`node-inner pill-${job.status}`}>
                                   {getServiceIcon(job.service)}
                                </div>
                             </div>
                             <div className="timeline-content-card glass-card">
                                 <div className="card-header" onClick={() => toggleExpand(job.id)} style={{ cursor: 'pointer' }}>
                                    <div className="customer-block">
                                       <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                          <h3 className="company-name">{job.customer.company}</h3>
                                          {isPrivilegedUser && (
                                            <span className="lpo-badge-inline">
                                              {getLpoName(job.lpo_id)}
                                            </span>
                                          )}
                                       </div>
                                       <div className="contact-details">
                                          {(job.customer.firstName || job.customer.lastName) && (
                                            <div className="contact-row" title="Contact Person">
                                              <User size={12} />
                                              <span>{job.customer.firstName || ''} {job.customer.lastName || ''}</span>
                                            </div>
                                          )}
                                          {job.customer.email && (
                                            <div className="contact-row" title="Email">
                                              <Mail size={12} />
                                              <span>{job.customer.email}</span>
                                            </div>
                                          )}
                                          {job.customer.phone && (
                                            <div className="contact-row phone-interactive" title="Phone">
                                              <Phone size={12} />
                                              <span>{job.customer.phone}</span>
                                              <div className="phone-actions">
                                                <a href={`tel:${job.customer.phone}`} className="action-link call" onClick={(e) => e.stopPropagation()} title="Call Customer">
                                                  <Phone size={12} />
                                                </a>
                                                <a href={`sms:${job.customer.phone}`} className="action-link sms" onClick={(e) => e.stopPropagation()} title="Text Customer">
                                                  <MessageSquare size={12} />
                                                </a>
                                              </div>
                                            </div>
                                          )}
                                       </div>
                                       <div className="location-info">
                                          <MapPin size={12} />
                                          <span>{job.customer.suburb}, {job.customer.state}</span>
                                        </div>
                                        {/* Franchisee Details on Main Card */}
                                        {customerDetailsMap[`${job.lpo_id}_${job.customer.company}`]?.linkedZeeDetails && 
                                         customerDetailsMap[`${job.lpo_id}_${job.customer.company}`].linkedZeeDetails.length > 0 && (
                                          <div className="card-zee-list" onClick={(e) => e.stopPropagation()}>
                                            {customerDetailsMap[`${job.lpo_id}_${job.customer.company}`].linkedZeeDetails.map((detail: any, zIdx: number) => {
                                              const zee = parseZeeDetails(detail as string);
                                              return (
                                                <div key={zIdx} className="card-zee-item">
                                                  <div className="zee-main-label">
                                                    <User size={10} />
                                                    <span>{zee.name}</span>
                                                  </div>
                                                  <div className="zee-main-actions">
                                                    {zee.email && (
                                                      <a href={`mailto:${zee.email}`} className="zee-action-link" title={`Email ${zee.name}`}>
                                                        <Mail size={10} />
                                                      </a>
                                                    )}
                                                    {zee.mobile && (
                                                      <a href={`sms:${zee.mobile}`} className="zee-action-link" title={`SMS ${zee.name}`}>
                                                        <MessageSquare size={10} />
                                                      </a>
                                                    )}
                                                  </div>
                                                </div>
                                              );
                                            })}
                                          </div>
                                        )}

                                    </div>
                                    <div className="header-meta-group">
                                       {/* POD Badge */}
                                       {job.podPhotos && job.podPhotos.length > 0 ? (
                                         <div 
                                           className="pod-badge available"
                                           onClick={(e) => {
                                             e.stopPropagation();
                                             handleOpenPod(job, 'view');
                                           }}
                                           title="Proof of Delivery verified - Click to view photos"
                                         >
                                           <Camera size={11} />
                                           <span>POD ({job.podPhotos.length})</span>
                                         </div>
                                       ) : (isPrivilegedUser && (job.date === today || job.status === 'completed')) ? (
                                         <div 
                                           className="pod-badge upload-prompt"
                                           onClick={(e) => {
                                             e.stopPropagation();
                                             handleOpenPod(job, 'upload');
                                           }}
                                           title="Admin: Upload Proof of Delivery"
                                         >
                                           <Camera size={11} />
                                           <span>+ POD</span>
                                         </div>
                                       ) : null}
                                       {isPrivilegedUser && job.date === today && (
                                         <div className={`ns-sync-badge ${job.syncedWithNetSuite ? 'synced' : 'unsynced'}`}>
                                           {job.syncedWithNetSuite ? (
                                             <>
                                               <CheckCircle2 size={11} />
                                               <span>NetSuite Synced</span>
                                             </>
                                           ) : (
                                             <>
                                               <AlertCircle size={11} />
                                               <span>NetSuite Unsynced</span>
                                             </>
                                           )}
                                         </div>
                                       )}
                                       <div className={`type-tag type-${job.jobType === 'scheduled' || job.jobType === 'scheduled_instance' ? 'recurring' : 'one-off'}`}>
                                          {job.jobType === 'scheduled' || job.jobType === 'scheduled_instance' ? <Repeat size={10} /> : <Clock size={10} />}
                                          <span>{job.jobType === 'scheduled' || job.jobType === 'scheduled_instance' ? 'Recurring' : 'One-off'}</span>
                                       </div>
                                       <div className={`status-tag status-${
                                         ((activeTab === 'history' || activeTab === 'expired-requests') && job.date < today && (job.status === 'pending' || job.status === 'new-time-proposed' || job.status === 'awaiting-activation')) ? 'not-accepted' :
                                         isUnperformedJob(job) ? 'unperformed' :
                                         job.status
                                       }`}>
                                          {(activeTab === 'history' || activeTab === 'expired-requests') && job.date < today && (job.status === 'pending' || job.status === 'new-time-proposed' || job.status === 'awaiting-activation') ? 'Not Accepted' :
                                           isUnperformedJob(job) ? 'Unperformed' :
                                           job.status === 'awaiting-driver' ? 'Awaiting Driver' : 
                                           job.status === 'new-time-proposed' ? 'Time Proposed' :
                                           job.status === 'awaiting-activation' ? 'Awaiting Activation' :
                                           job.status}
                                        </div>
                                       {(job.recreatedToJobId || job.recreatedToDate === today) && activeTab === 'history' && (
                                         <div className="recreated-indicator-pill" title={`Recreated for today (Job ID: ${job.recreatedToJobId || ''})`}>
                                           <RotateCcw size={10} />
                                           <span>Recreated for Today</span>
                                         </div>
                                       )}
                                       {job.recreatedFromJobId && job.date === today && (
                                         <div className="recreated-indicator-pill" title={`Recreated from past job #${job.recreatedFromJobId}`}>
                                           <RotateCcw size={10} />
                                           <span>Recreated</span>
                                         </div>
                                       )}
                                       <div className="expand-icon">
                                         {expandedJobIds.has(job.id) ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                                       </div>
                                    </div>
                                 </div>

                                 {expandedJobIds.has(job.id) && (
                                   <div className="job-stops-container fade-in">
                                      <div className="stops-visual-line"></div>
                                      {sortStops(job.stops).map((stop: any, sIdx: number) => (
                                        <div key={sIdx} className="stop-entry">
                                          <div className={`stop-node ${stop.type}`}></div>
                                          <div className="stop-details">
                                            <div className="stop-type-header">
                                              <span className="type-pill">{stop.label || stop.type.toUpperCase()}</span>
                                              <span className="stop-seq">STOP {stop.sequence}</span>
                                            </div>
                                            <div className="stop-loc-name">{stop.locationName}</div>
                                            <div className="stop-addr">{stop.address}, {stop.suburb}</div>
                                          </div>
                                          <div className="stop-action-group">
                                            <div className={`stop-status-pill ${stop.status}`}>{stop.status}</div>
                                            {stop.status !== 'completed' && (activeTab !== 'pending') && (
                                              <button 
                                                className="btn-complete-stop"
                                                onClick={() => handleUpdateStopStatus(job.id, stop.originalIndex, 'completed')}
                                                title="Mark Stop Completed"
                                              >
                                                <CheckCircle2 size={16} />
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      ))}
                                      {(!job.stops || job.stops.length === 0) && (
                                        <div className="legacy-hint">
                                          Consolidated view unavailable for legacy records.
                                        </div>
                                      )}

                                       
                                       {customerDetailsMap[`${job.lpo_id}_${job.customer.company}`]?.linkedZeeDetails && 
                                        customerDetailsMap[`${job.lpo_id}_${job.customer.company}`].linkedZeeDetails.length > 0 && (
                                         <div className="zee-details-section">
                                           <div className="zee-section-header">
                                             <User size={14} />
                                             <h4>Franchisee Details</h4>
                                           </div>
                                           <div className="zee-list">
                                             {customerDetailsMap[`${job.lpo_id}_${job.customer.company}`].linkedZeeDetails.map((detail: string, zIdx: number) => {
                                               const zee = parseZeeDetails(detail);
                                               return (
                                                 <div key={zIdx} className="zee-item glass">
                                                   <div className="zee-info">
                                                     <span className="zee-name">{zee.name}</span>
                                                     <div className="zee-contacts">
                                                       {zee.email && (
                                                         <div className="zee-contact-text">
                                                           <Mail size={12} />
                                                           <span>{zee.email}</span>
                                                         </div>
                                                       )}
                                                       {zee.mobile && (
                                                         <div className="zee-contact-text">
                                                           <MessageSquare size={12} />
                                                           <span>{zee.mobile}</span>
                                                         </div>
                                                       )}
                                                     </div>
                                                   </div>
                                                   <div className="zee-actions">
                                                     {zee.email && (
                                                       <a href={`mailto:${zee.email}`} className="zee-btn email" title="Email Franchisee" onClick={(e) => e.stopPropagation()}>
                                                         <Mail size={14} />
                                                         <span>Email</span>
                                                       </a>
                                                     )}
                                                     {zee.mobile && (
                                                       <a href={`sms:${zee.mobile}`} className="zee-btn sms" title="SMS Franchisee" onClick={(e) => e.stopPropagation()}>
                                                         <MessageSquare size={14} />
                                                         <span>SMS</span>
                                                       </a>
                                                     )}
                                                   </div>
                                                 </div>
                                               );
                                             })}
                                           </div>
                                         </div>
                                       )}

                                       {/* Proof of Delivery (POD) Section */}
                                       <div className="pod-details-section">
                                         <div className="pod-section-header">
                                           <div className="pod-title-group">
                                             <Camera size={14} />
                                             <h4>Proof of Delivery (POD)</h4>
                                             {job.podPhotos && job.podPhotos.length > 0 && (
                                               <span className="pod-count-badge">
                                                 <CheckCircle2 size={11} />
                                                 {job.podPhotos.length} {job.podPhotos.length === 1 ? 'Photo' : 'Photos'}
                                               </span>
                                             )}
                                           </div>
                                           {isPrivilegedUser && (
                                             <button 
                                               className="btn-pod-inline-action"
                                               onClick={(e) => {
                                                 e.stopPropagation();
                                                 handleOpenPod(job, 'upload');
                                               }}
                                             >
                                               <Upload size={12} />
                                               <span>{job.podPhotos && job.podPhotos.length > 0 ? 'Manage POD' : 'Upload POD'}</span>
                                             </button>
                                           )}
                                         </div>

                                         {job.podPhotos && job.podPhotos.length > 0 ? (
                                           <div className="pod-inline-gallery">
                                             <div className="pod-inline-grid">
                                               {job.podPhotos.map((photo: any, pIdx: number) => (
                                                 <div 
                                                   key={photo.id || pIdx} 
                                                   className="pod-inline-card"
                                                   onClick={(e) => {
                                                     e.stopPropagation();
                                                     handleOpenPod(job, 'view', pIdx);
                                                   }}
                                                   title="Click to view full image"
                                                 >
                                                   <img src={photo.url} alt={`POD ${pIdx + 1}`} className="pod-inline-img" />
                                                   <div className="pod-inline-overlay">
                                                     <Eye size={15} />
                                                     <span>View</span>
                                                   </div>
                                                   {photo.uploadedAt && (
                                                     <div className="pod-inline-time">
                                                       {new Date(photo.uploadedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                     </div>
                                                   )}
                                                 </div>
                                               ))}
                                             </div>
                                             {job.podNotes && (
                                               <div className="pod-inline-notes">
                                                 <MessageSquare size={12} />
                                                 <span>{job.podNotes}</span>
                                               </div>
                                             )}
                                           </div>
                                         ) : (
                                           <div className="pod-inline-empty">
                                             <Camera size={16} className="pod-empty-icon" />
                                             <span>{isPrivilegedUser ? "No Proof of Delivery uploaded yet. Click '+ Upload POD' to attach photos." : "No Proof of Delivery photos uploaded for this job yet."}</span>
                                           </div>
                                         )}
                                       </div>
                                   </div>
                                 )}

                                 {(activeTab === 'declined' || job.status === 'cancelled') && (
                                   <div className="decline-details-card fade-in" style={job.status === 'cancelled' ? { borderLeft: '4px solid var(--danger)' } : {}}>
                                      <div className="decline-reason-badge">
                                         <XCircle size={12} />
                                         <span>{job.rejectionReason || job.cancellationReason || 'Other Reason'}</span>
                                      </div>
                                      {(job.rejectionNotes || job.cancellationNotes) && (
                                        <div className="decline-notes-content">
                                          <MessageSquare size={12} className="notes-icon" />
                                          <p>{job.rejectionNotes || job.cancellationNotes}</p>
                                        </div>
                                      )}
                                   </div>
                                  )}

                                <div className="card-meta">
                                   <div className="meta-pill">
                                      <Clock size={12} />
                                      <span>{job.service.replace(/-/g, ' ')}</span>
                                   </div>
                                   <div className="meta-pill">
                                      <RotateCcw size={12} />
                                      <span>{job.billing}</span>
                                   </div>
                                    <div className="job-ref">
                                      <div 
                                        className="ref-id interactive" 
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSupportJobId(job.id);
                                          setSupportMetadata({
                                            lpoName: lpo?.name,
                                            companyName: job.customer?.company,
                                            contactName: job.customer?.contactName,
                                            contactEmail: job.customer?.email,
                                            contactPhone: job.customer?.phone,
                                            serviceType: job.service,
                                            billing: job.billing
                                          });
                                          setIsSupportModalOpen(true);
                                        }}
                                        title="Click for support"
                                      >
                                        REF: {job.id}
                                      </div>
                                      <button 
                                        className="copy-ref-icon"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          navigator.clipboard.writeText(job.id);
                                          alert("Reference ID copied!");
                                        }}
                                        title="Copy Reference ID"
                                      >
                                        <Copy size={12} />
                                      </button>
                                    </div>
                                </div>

                                <div className="card-actions">
                                      {/* NetSuite Sync Button for Active Unsynced Jobs (Admin / SuperAdmin) */}
                                      {isPrivilegedUser && job.date === today && !job.syncedWithNetSuite && (
                                        <button 
                                          className="btn-sync-netsuite"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleSyncJobNetSuite(job);
                                          }}
                                          disabled={syncingJobIds.has(job.id)}
                                          title="Sync this job with NetSuite"
                                        >
                                          <RefreshCw size={14} className={syncingJobIds.has(job.id) ? "spin" : ""} />
                                          <span>{syncingJobIds.has(job.id) ? "SYNCING..." : "SYNC NETSUITE"}</span>
                                        </button>
                                      )}

                                      {/* Recreate Button for Unperformed History Jobs (Admin / SuperAdmin) */}
                                      {isPrivilegedUser && activeTab === 'history' && isUnperformedJob(job) && (
                                        <button 
                                          className="btn-recreate-today"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleRecreateJobForToday(job);
                                          }}
                                          disabled={recreatingJobIds.has(job.id)}
                                          title={job.recreatedToJobId || job.recreatedToDate === today ? `Recreate this unperformed job for today again (already recreated as #${job.recreatedToJobId || ''})` : "Recreate this unperformed job for today"}
                                        >
                                          {recreatingJobIds.has(job.id) ? (
                                            <>
                                              <RefreshCw size={14} className="spin" />
                                              <span>RECREATING...</span>
                                            </>
                                          ) : (
                                            <>
                                              <Plus size={14} />
                                              <span>{job.recreatedToJobId || job.recreatedToDate === today ? "RECREATE AGAIN" : "RECREATE FOR TODAY"}</span>
                                            </>
                                          )}
                                        </button>
                                      )}

                                      {/* View POD Button for Operators & Admins if POD exists */}
                                      {job.podPhotos && job.podPhotos.length > 0 && (
                                        <button 
                                          className="btn-view-pod"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleOpenPod(job, 'view');
                                          }}
                                          title="View Proof of Delivery photos"
                                        >
                                          <Camera size={14} />
                                          <span>VIEW POD ({job.podPhotos.length})</span>
                                        </button>
                                      )}

                                      {/* Upload POD Button for Admins / Superadmins if no POD exists */}
                                      {isPrivilegedUser && (!job.podPhotos || job.podPhotos.length === 0) && (job.date === today || job.status === 'completed') && (
                                        <button 
                                          className="btn-upload-pod"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleOpenPod(job, 'upload');
                                          }}
                                          title="Upload Proof of Delivery"
                                        >
                                          <Upload size={14} />
                                          <span>UPLOAD POD</span>
                                        </button>
                                      )}

                                      {activeTab === 'expired-requests' ? (
                                       <div className="messaging-group">
                                         <button className="btn-primary-glass mini-chat" onClick={() => handleRebook(job)}>
                                            <RotateCcw size={16} />
                                            <span>REBOOK</span>
                                         </button>
                                       </div>
                                      ) : activeTab === 'pending' || activeTab === 'declined' ? (
                                       <div className="messaging-group">
                                          {isPrivilegedUser && activeTab === 'pending' && (
                                            <button 
                                              className="btn-primary-glass mini-chat" 
                                              style={{ background: 'rgba(34, 197, 94, 0.15)', borderColor: 'rgba(34, 197, 94, 0.4)', color: '#4ade80' }}
                                              onClick={() => window.open(`/request/${job.id}`, '_blank')}
                                              title="Review and Accept Job Request"
                                            >
                                              <CheckCircle2 size={16} />
                                              <span>ACCEPT JOB</span>
                                            </button>
                                          )}
                                         <button className="btn-primary-glass mini-chat" onClick={() => window.open(`/request/${job.id}`, '_blank')}>
                                            <MessageSquare size={16} />
                                            <span>CHAT & MANAGE</span>
                                         </button>
                                       </div>
                                     ) : (
                                       <div className="messaging-group">
                                          {job.originalRequestId && job.date >= today ? (
                                            <button className="btn-primary-glass mini-chat live-chat-highlight" onClick={() => window.open(`/request/${job.originalRequestId}`, '_blank')}>
                                               <MessageSquare size={16} />
                                               <span>LIVE CHAT</span>
                                            </button>
                                          ) : (
                                            <button className="btn-primary-glass mini-chat" onClick={() => handleCommunication(job)}>
                                               <MessageSquare size={16} />
                                               <span>CONTACT OPERATOR</span>
                                            </button>
                                          )}
                                       </div>
                                     )}
                                     {activeTab !== 'expired-requests' && (
                                       <div className="overflow-menu">
                                          <div className="menu-trigger">
                                             <MoreHorizontal size={18} />
                                             <div className="menu-dropdown glass">
                                                {activeTab === 'pending' || activeTab === 'declined' ? (
                                                  <>
                                                     {isPrivilegedUser && activeTab === 'pending' && (
                                                       <button 
                                                         onClick={() => window.open(`/request/${job.id}`, '_blank')}
                                                         style={{ color: '#4ade80' }}
                                                       >
                                                         <CheckCircle2 size={14} /> Review & Accept Request
                                                       </button>
                                                     )}
                                                    {/* POD Option */}
                                                    {isPrivilegedUser ? (
                                                      <button 
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          handleOpenPod(job, 'upload');
                                                        }}
                                                      >
                                                        <Camera size={14} /> {job.podPhotos && job.podPhotos.length > 0 ? "Manage POD Photos" : "Upload Proof of Delivery"}
                                                      </button>
                                                    ) : (job.podPhotos && job.podPhotos.length > 0) ? (
                                                      <button 
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          handleOpenPod(job, 'view');
                                                        }}
                                                      >
                                                        <Camera size={14} /> View Proof of Delivery
                                                      </button>
                                                    ) : null}
                                                    <button onClick={() => handleEditRequest(job)}><RotateCcw size={14} /> Edit Request</button>
                                                    {isPrivilegedUser ? (
                                                      <>
                                                        <button className="cancel" onClick={() => handleCancelRequest(job.id)}><XCircle size={14} /> Cancel Request</button>
                                                        <button className="cancel" onClick={() => handleDeleteRequest(job.id)}><Trash2 size={14} /> Delete Request</button>
                                                      </>
                                                    ) : (
                                                      <button className="cancel" onClick={() => handleDeleteRequest(job.id)}><Trash2 size={14} /> Delete Request</button>
                                                    )}
                                                  </>
                                                ) : (
                                                  <>
                                                    {/* POD Option */}
                                                    {isPrivilegedUser ? (
                                                      <button 
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          handleOpenPod(job, 'upload');
                                                        }}
                                                      >
                                                        <Camera size={14} /> {job.podPhotos && job.podPhotos.length > 0 ? "Manage POD Photos" : "Upload Proof of Delivery"}
                                                      </button>
                                                    ) : (job.podPhotos && job.podPhotos.length > 0) ? (
                                                      <button 
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          handleOpenPod(job, 'view');
                                                        }}
                                                      >
                                                        <Camera size={14} /> View Proof of Delivery
                                                      </button>
                                                    ) : null}
                                                    {/* NetSuite Sync Option in Dropdown */}
                                                    {isPrivilegedUser && job.date === today && (
                                                      <button 
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          handleSyncJobNetSuite(job);
                                                        }}
                                                        disabled={syncingJobIds.has(job.id)}
                                                      >
                                                        <RefreshCw size={14} className={syncingJobIds.has(job.id) ? "spin" : ""} />
                                                        {job.syncedWithNetSuite ? "Re-sync with NetSuite" : "Sync with NetSuite"}
                                                      </button>
                                                    )}

                                                    {/* Recreate Job Option in Dropdown */}
                                                    {isPrivilegedUser && activeTab === 'history' && isUnperformedJob(job) && (
                                                      <button 
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          handleRecreateJobForToday(job);
                                                        }}
                                                        disabled={recreatingJobIds.has(job.id)}
                                                      >
                                                        <Plus size={14} /> {job.recreatedToJobId || job.recreatedToDate === today ? "Recreate for Today Again" : "Recreate for Today"}
                                                      </button>
                                                    )}

                                                    <button onClick={() => handleRebook(job)}><RotateCcw size={14} /> Rebook</button>
                                                    {(job.status !== 'accepted' && job.status !== 'rejected' && job.status !== 'in-progress' && job.status !== 'completed') && (
                                                      <button className="cancel" onClick={() => handleDelete(job.id)}><Trash2 size={14} /> {job.status === 'awaiting-driver' ? 'Cancel Job' : 'Cancel'}</button>
                                                    )}
                                                  </>
                                                )}
                                             </div>
                                          </div>
                                       </div>
                                     )}
                                 </div>
                             </div>
                          </div>
                        ))}
                     </div>
                   ))}
                 </div>
               )}
            </div>
          </div>
        </div>
      </div>

      {/* Communication Modal */}
      <div className={`modal-overlay ${isCommModalOpen ? 'active' : ''}`}>
        <div className="modal-content card glass fade-in">
          <div className="modal-header">
            <div className="header-title">
              <MessageSquare size={20} />
              <h2>Contact Operator</h2>
            </div>
            <button className="close-btn" onClick={() => setIsCommModalOpen(false)}>
              <X size={20} />
            </button>
          </div>

          {selectedJobForComm && (
            <div className="schedule-info-summary">
              <div className="m-company">{selectedJobForComm.customer.company}</div>
              <div className="m-address">
                <MapPin size={14} />
                <span>{selectedJobForComm.customer.address}, {selectedJobForComm.customer.suburb}</span>
              </div>
            </div>
          )}

          <div className="mgmt-section">
            <label className="m-label">Your Message</label>
            <p className="m-hint">This message will be sent to the operator via Email and SMS.</p>
            <textarea 
              className="comm-textarea"
              placeholder="Type your message here..."
              value={commMessage}
              onChange={(e) => setCommMessage(e.target.value)}
              rows={5}
              disabled={isSending}
            />
          </div>

          <div className="modal-actions">
            <button 
              className="btn-secondary-glass" 
              onClick={() => setIsCommModalOpen(false)}
              disabled={isSending}
            >
              Cancel
            </button>
            <button 
              className="btn-primary-glass" 
              onClick={submitCommunication}
              disabled={isSending || !commMessage.trim()}
              style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 24px' }}
            >
              {isSending ? <RefreshCw size={18} className="spin" /> : 'Send Message'}
            </button>
          </div>
        </div>
      </div>

      <SupportEmailModal 
        isOpen={isSupportModalOpen} 
        onClose={() => setIsSupportModalOpen(false)}
        jobId={supportJobId}
        contextTitle={supportJobId ? `Job Reference: ${supportJobId}` : undefined}
        metadata={supportMetadata}
      />

      <CancelJobModal 
        isOpen={isCancelModalOpen}
        onClose={() => setIsCancelModalOpen(false)}
        job={selectedJobForCancel}
        onSuccess={() => {
          // Update local state to reflect cancellation
          if (selectedJobForCancel) {
            setJobs(jobs.map(j => j.id === selectedJobForCancel.id ? { ...j, status: 'cancelled' } : j));
          }
          alert("Job cancelled and dispatch notified.");
        }}
      />

      <PodModal 
        isOpen={isPodModalOpen}
        onClose={() => setIsPodModalOpen(false)}
        job={selectedJobForPod}
        isAdmin={isPrivilegedUser}
        mode={podModalMode}
        initialPhotoIndex={podInitialPhotoIndex}
        onSuccess={handlePodSuccess}
      />

      <style>{`
        .job-manager-premium {
          position: relative;
          min-height: 100vh;
          background: var(--offwhite);
          overflow-x: hidden;
        }

        .mesh-bg {
          position: fixed;
          top: 0; left: 0; right: 0; bottom: 0;
          z-index: 0; filter: blur(100px); opacity: 0.5;
        }
        .blob { position: absolute; border-radius: 50%; width: 600px; height: 600px; background: var(--cream-warm); animation: blobMove 15s infinite alternate; }
        .blob-1 { top: -100px; right: -100px; }
        .blob-2 { bottom: -100px; left: -100px; background: var(--gold); opacity: 0.2; animation-delay: -5s; }

        @keyframes blobMove {
          0% { transform: translate(0, 0) scale(1); }
          100% { transform: translate(100px, 50px) scale(1.1); }
        }

        .content-container { position: relative; z-index: 1; max-width: 1200px; margin: 0 auto; padding: 40px 24px 100px; }

        .page-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 40px; }
        .title-area { display: flex; gap: 20px; align-items: center; }
        .header-icon { width: 44px; height: 44px; color: var(--ink); }
        .page-header h1 { font-family: var(--font-headings); font-size: 2.2rem; font-weight: 400; color: var(--ink); margin: 0; letter-spacing: -0.025em; }
        .page-header p { margin: 4px 0 0; color: var(--ink-soft); font-size: 1rem; font-weight: 400; }



        .btn-premium-action {
          background: var(--ink);
          color: white;
          border: none;
          padding: 14px 28px;
          border-radius: 18px;
          font-weight: 800;
          display: flex;
          align-items: center;
          gap: 12px;
          cursor: pointer;
          box-shadow: 0 10px 25px rgba(26, 61, 51, 0.2);
          transition: all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
        }
        .btn-premium-action:hover { transform: translateY(-4px); box-shadow: 0 15px 35px rgba(26, 61, 51, 0.25); }

        .dashboard-layout-with-sidebar {
          display: flex;
          flex-direction: column;
          gap: 24px;
        }

        @media (min-width: 1024px) {
          .dashboard-layout-with-sidebar {
            display: grid;
            grid-template-columns: 240px 1fr;
            align-items: start;
          }
          .desktop-only { display: block; }
          .mobile-tabs-dropdown { display: none !important; }
          .controls-row { display: none; }
        }
        
        @media (max-width: 1023px) {
          .desktop-only { display: none; }
          .mobile-tabs-dropdown { display: block; }
          .controls-row { justify-content: space-between; }
        }

        .dashboard-sidebar {
          position: sticky;
          top: 100px;
          background: rgba(255, 255, 255, 0.4);
          border: 1px solid rgba(255, 255, 255, 0.5);
          border-radius: 16px;
          padding: 24px;
          backdrop-filter: blur(20px);
          box-shadow: 0 8px 32px rgba(0, 0, 0, 0.05);
        }

        .sidebar-title {
          font-size: 0.85rem;
          text-transform: uppercase;
          letter-spacing: 1px;
          color: var(--ink);
          opacity: 0.6;
          margin-bottom: 20px;
          font-weight: 700;
          margin-top: 0;
        }

        .vertical-tabs {
          display: flex;
          flex-direction: column;
          gap: 12px;
        }

        .vertical-tab-btn {
          display: flex;
          align-items: center;
          gap: 12px;
          width: 100%;
          padding: 12px 16px;
          border: none;
          background: transparent;
          color: var(--ink);
          font-weight: 500;
          font-size: 1.05rem;
          border-radius: 12px;
          cursor: pointer;
          transition: all 0.2s ease;
          text-align: left;
          margin-bottom: 4px;
        }

        .vertical-tab-btn:hover {
          background: rgba(0, 0, 0, 0.02);
        }

        .vertical-tab-btn.active {
          background: rgba(224, 184, 107, 0.15);
          color: #7d653a;
          font-weight: 700;
        }

        .vertical-tab-btn svg {
          color: inherit;
          opacity: 0.8;
        }

        .vertical-tab-btn .count-badge {
          margin-left: auto;
          background: rgba(0, 0, 0, 0.04);
          padding: 2px 10px;
          border-radius: 20px;
          font-size: 0.8rem;
          font-weight: 600;
          color: var(--ink-soft);
        }
        
        .vertical-tab-btn.active .count-badge {
          background: rgba(0, 0, 0, 0.05);
          color: #7d653a;
        }

        .sidebar-separator {
          height: 1px;
          background: rgba(0, 0, 0, 0.05);
          margin: 12px 16px;
        }

        .sidebar-title {
          font-family: var(--font-ui);
          font-size: 0.75rem;
          font-weight: 800;
          color: var(--ink-soft);
          opacity: 0.6;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          margin: 0 16px 20px;
        }

        .dashboard-grid { display: flex; flex-direction: column; gap: 24px; }

        .stats-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin-bottom: 32px; }
        .stat-card {
          padding: 24px;
          border-radius: 24px;
          display: flex;
          align-items: center;
          gap: 16px;
        }
        .stat-icon { width: 50px; height: 50px; border-radius: 14px; display: flex; align-items: center; justify-content: center; }
        .stat-data { display: flex; flex-direction: column; }
        .stat-label { font-family: var(--font-ui); font-size: 0.7rem; font-weight: 500; color: var(--ink-soft); opacity: 0.6; text-transform: uppercase; letter-spacing: 0.16em; }
        .stat-value { font-family: var(--font-headings); font-size: 1.6rem; font-weight: 500; color: var(--ink); }

        .filter-bar {
          display: flex;
          justify-content: space-between;
          padding: 12px;
          margin-bottom: 24px;
          border-radius: 20px;
          position: relative;
          z-index: 10;
        }
        .search-pill {
          flex: 1;
          display: flex;
          align-items: center;
          gap: 12px;
          background: rgba(255, 255, 255, 0.8);
          padding: 0 20px;
          border-radius: 14px;
          max-width: 400px;
        }
        .search-pill input { border: none; background: transparent; padding: 14px 0; width: 100%; font-weight: 500; font-size: 0.95rem; }
        .filter-actions { display: flex; gap: 8px; }
        .lpo-select-custom { min-width: 200px; }

        .btn-secondary-glass {
          background: rgba(255, 255, 255, 0.8);
          border: 1px solid rgba(255, 255, 255, 0.5);
          color: var(--ink);
          padding: 0 16px;
          border-radius: 14px;
          font-weight: 700;
          cursor: pointer;
          display: flex; align-items: center; gap: 8px;
        }
        .btn-secondary-glass.icon-only {
          padding: 10px;
          justify-content: center;
        }
        .timeline-container { position: relative; padding-top: 20px; }
        .timeline-manifest { position: relative; padding-left: 60px; }
        .timeline-rail {
          position: absolute; left: 24px; top: 0; bottom: 0; width: 4px;
          background: var(--cream-warm); border-radius: 4px;
        }
        
        .date-separator {
          display: flex; align-items: center; gap: 20px; margin: 40px 0 24px -60px;
        }
        .separator-line { flex: 1; height: 1px; background: rgba(0, 65, 65, 0.1); }
        .date-badge {
          padding: 8px 24px; border-radius: 50px; background: white !important;
          display: flex; align-items: center; gap: 10px; font-family: var(--font-ui); font-weight: 500;
          color: var(--ink); font-size: 0.75rem; box-shadow: 0 4px 15px rgba(26, 61, 51, 0.05);
          text-transform: uppercase; letter-spacing: 0.16em;
        }

        .timeline-item { position: relative; margin-bottom: 24px; display: flex; align-items: center; }
        .timeline-node {
          position: absolute; left: -60px; width: 44px; height: 44px;
          display: flex; align-items: center; justify-content: center; z-index: 2;
        }
        .node-inner {
          width: 44px; height: 44px; border-radius: 14px; display: flex; align-items: center; justify-content: center;
          background: white; border: 3px solid var(--offwhite); color: var(--ink);
          box-shadow: 0 8px 20px rgba(26, 61, 51, 0.08); transition: all 0.3s;
        }
        .node-inner.pill-awaiting-driver { border-color: var(--ink); color: var(--ink); }
        .node-inner.pill-cancelled { border-color: var(--danger); color: var(--danger); }

        .timeline-content-card {
          flex: 1; padding: 20px 24px; border-radius: 24px; background: rgba(255,255,255,0.6);
          transition: all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
          border: 1px solid rgba(255,255,255,0.4);
        }
        .timeline-content-card:hover {
          transform: translateX(10px); background: rgba(255,255,255,0.9);
          box-shadow: 0 15px 40px rgba(26, 61, 51, 0.08);
        }

        .card-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 16px; }
        .company-name { font-family: var(--font-headings); font-size: 1.1rem; font-weight: 500; color: var(--ink); margin: 0; }
        .contact-details { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; margin-bottom: 8px; }
        .contact-row { display: flex; align-items: center; gap: 8px; color: var(--ink-soft); font-size: 0.75rem; font-weight: 600; }
        .contact-row svg { opacity: 0.6; flex-shrink: 0; }
        
        .phone-interactive { position: relative; }
        .phone-actions { display: inline-flex; gap: 6px; margin-left: 10px; vertical-align: middle; }
        .action-link {
          width: 22px; height: 22px; border-radius: 6px; display: flex; align-items: center; justify-content: center;
          background: rgba(26, 61, 51, 0.05); color: var(--ink); transition: all 0.2s; text-decoration: none;
        }
        .action-link:hover { transform: scale(1.15); color: white; }
        .action-link.call:hover { background: #2ecc71; }
        .action-link.sms:hover { background: #3498db; }

        .location-info { display: flex; align-items: center; gap: 6px; color: var(--ink-soft); opacity: 0.6; font-size: 0.75rem; font-weight: 600; margin-top: 4px; }
        
        .status-tag {
          padding: 4px 10px; border-radius: 8px; font-family: var(--font-ui); font-size: 0.55rem; font-weight: 500;
          text-transform: uppercase; background: var(--cream-warm); color: var(--ink-soft); letter-spacing: 0.16em;
        }
        .status-tag.status-awaiting-driver { background: var(--cream-warm); color: var(--ink); }
        .status-tag.status-not-accepted { background: var(--cream-warm); color: var(--gold); }
        .status-tag.status-unperformed { background: var(--cream-warm); color: var(--danger); font-weight: 700; }
        .status-tag.status-accepted { background: var(--cream-warm); color: var(--ink); }
        .status-tag.status-in-progress { background: var(--cream-warm); color: var(--ink); }
        .status-tag.status-completed { background: var(--ink); color: white; }
        .status-tag.status-cancelled { background: var(--cream-warm); color: var(--danger); }
        .status-tag.status-new-time-proposed { background: #e8f4fd; color: #3498db; }
        .status-tag.status-awaiting-activation { background: #fff8e1; color: #f39c12; }

        .type-tag {
          padding: 4px 10px; border-radius: 8px; font-family: var(--font-ui); font-size: 0.55rem; font-weight: 700;
          text-transform: uppercase; display: flex; align-items: center; gap: 4px; letter-spacing: 0.05em;
        }
        .type-tag.type-one-off { background: rgba(0, 0, 0, 0.04); color: var(--ink-soft); }
        .type-tag.type-recurring { background: rgba(224, 184, 107, 0.15); color: #7d653a; }

        .card-meta { display: flex; gap: 16px; align-items: center; margin-bottom: 16px; }
        .meta-pill { display: flex; align-items: center; gap: 6px; font-size: 0.75rem; font-weight: 700; color: var(--ink-soft); opacity: 0.6; text-transform: capitalize; }
        .job-ref { margin-left: auto; display: flex; align-items: center; gap: 8px; }
        .ref-id { font-family: var(--font-ui); font-size: 0.65rem; color: var(--ink-soft); opacity: 0.4; font-weight: 500; cursor: pointer; transition: opacity 0.2s; }
        .ref-id:hover { opacity: 0.8; }
        .copy-ref-icon { 
          background: rgba(0, 0, 0, 0.03); 
          border: none; 
          border-radius: 4px; 
          padding: 3px; 
          cursor: pointer; 
          display: flex; 
          align-items: center; 
          justify-content: center;
          color: var(--ink-soft);
          opacity: 0.4;
          transition: all 0.2s;
        }
        .copy-ref-icon:hover { background: rgba(0, 0, 0, 0.08); color: var(--ink); opacity: 0.8; }

        .decline-details-card {
          margin: 16px 0;
          padding: 16px;
          background: rgba(255, 71, 87, 0.04);
          border: 1px solid rgba(255, 71, 87, 0.1);
          border-radius: 16px;
        }
        .decline-reason-badge {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 6px 12px;
          background: #ff4757;
          color: white;
          border-radius: 10px;
          font-family: var(--font-ui);
          font-size: 0.65rem;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          margin-bottom: 12px;
          box-shadow: 0 4px 12px rgba(255, 71, 87, 0.2);
        }
        .decline-notes-content {
          display: flex;
          gap: 10px;
          align-items: flex-start;
          color: var(--ink);
          font-size: 0.85rem;
          line-height: 1.5;
        }
        .notes-icon {
          margin-top: 3px;
          color: #ff4757;
          opacity: 0.6;
          flex-shrink: 0;
        }
        .decline-notes-content p {
          margin: 0;
          font-weight: 500;
        }

        .card-actions {
          display: flex; justify-content: space-between; align-items: center;
          padding-top: 16px; border-top: 1px solid rgba(0,0,0,0.03);
        }
        .messaging-group { display: flex; gap: 8px; }
        .mini-action {
          padding: 8px 14px; border-radius: 10px; border: none; cursor: pointer;
          display: flex; align-items: center; gap: 8px; font-weight: 800; font-size: 0.7rem;
          transition: all 0.2s; background: white; border: 1px solid rgba(0,0,0,0.05);
        }
        .mini-action.sms { color: var(--ink); }
        .mini-action.email { color: #3498db; }
        .mini-action:hover { background: var(--ink); color: white; transform: translateY(-2px); }

        .overflow-menu { position: relative; }
        .menu-trigger { width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; border-radius: 10px; color: var(--ink-soft); cursor: pointer; }
        .menu-trigger:hover { background: rgba(26, 61, 51, 0.05); color: var(--ink); }
        .menu-dropdown {
          position: absolute; bottom: calc(100% + 8px); right: 0;
          min-width: 160px; border-radius: 16px; padding: 6px; z-index: 100;
          display: none; flex-direction: column; gap: 2px;
          background: rgba(255, 255, 255, 0.9);
          backdrop-filter: blur(15px);
          box-shadow: 0 10px 40px rgba(26, 61, 51, 0.15); 
          border: 1px solid rgba(26, 61, 51, 0.05);
        }
        /* Bridge the gap for hover */
        .menu-dropdown::after {
          content: '';
          position: absolute;
          top: 100%;
          left: 0;
          right: 0;
          height: 12px;
          background: transparent;
        }
        .menu-trigger:hover .menu-dropdown, .menu-dropdown:hover { display: flex; }
        .menu-dropdown button {
          padding: 10px 14px; border-radius: 10px; border: none; background: transparent;
          display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 0.8rem;
          color: var(--ink-soft); cursor: pointer; text-align: left;
        }
        .menu-dropdown button:hover { background: rgba(26, 61, 51, 0.05); color: var(--ink); }
        .menu-dropdown button.cancel:hover { background: #fff5f5; color: #ff4757; }

        @media (max-width: 700px) {
          .timeline-manifest { padding-left: 50px; }
          .timeline-rail { left: 18px; }
          .timeline-node { left: -54px; }
          .node-inner { width: 36px; height: 36px; border-radius: 10px; }
          .timeline-content-card { padding: 16px; border-radius: 16px; }
          .card-header { margin-bottom: 12px; }
          .company-name { font-size: 1rem; }
          .date-badge { font-size: 0.7rem; padding: 6px 16px; }
          .card-meta { flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
          .job-ref { width: 100%; margin: 0; }
          .page-header { flex-direction: column; gap: 16px; align-items: stretch; }
          .header-right .btn-premium-action { width: 100%; justify-content: center; }
          .card-actions { flex-direction: row; justify-content: space-between; align-items: center; padding-top: 12px; }
          .messaging-group { flex-direction: row; width: auto; gap: 8px; }
          .mini-action span, .mini-chat span { display: none; }
          .mini-action, .mini-chat { width: 36px; height: 36px; justify-content: center; padding: 0; }
          .overflow-menu { position: relative; top: auto; right: auto; }
        }


        .loading-state { padding: 100px; text-align: center; color: var(--ink-soft); opacity: 0.6; font-weight: 600; }

        .glass-card { background: rgba(255, 255, 255, 0.6); backdrop-filter: blur(10px); border: 1px solid rgba(255, 255, 255, 0.4); padding: 32px; }

        .controls-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; gap: 20px; }
        .tabs-glass { 
          display: flex; gap: 4px; background: rgba(26, 61, 51, 0.05); padding: 5px; border-radius: 16px; 
          border: 1px solid rgba(255,255,255,0.4);
          flex-wrap: wrap; justify-content: center;
        }
        .mobile-tabs-dropdown { display: none; width: 100%; }
        .mobile-tab-select { 
          width: 100%; padding: 16px; font-family: var(--font-headings); font-weight: 700; font-size: 1rem;
          color: var(--ink); background: white; border: 2px solid var(--cream-warm); border-radius: 16px; 
          appearance: none; background-image: url("data:image/svg+xml;charset=UTF-8,%3csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23095c7b' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3e%3cpolyline points='6 9 12 15 18 9'%3e%3c/polyline%3e%3c/svg%3e");
          background-repeat: no-repeat; background-position: right 16px center; background-size: 16px;
        }
        .tab-btn {
          padding: 8px 16px; border-radius: 12px; display: flex; align-items: center; justify-content: center; gap: 8px;
          color: var(--ink-soft); font-weight: 700; font-size: 0.85rem; transition: all 0.2s;
          flex: 1 1 calc(33.333% - 8px); min-width: 130px; text-align: center;
        }
        .tab-btn.active { background: white; color: var(--ink); box-shadow: 0 4px 12px rgba(26, 61, 51, 0.05); }
        .count-badge {
          background: rgba(26, 61, 51, 0.1); color: var(--ink); 
          font-family: var(--font-ui); font-size: 0.6rem; padding: 2px 6px; border-radius: 6px;
          font-weight: 500;
        }

        .select-glass:focus { border-color: var(--ink); }

        .date-picker-glass {
          display: flex; align-items: center; gap: 8px; background: rgba(255, 255, 255, 0.8);
          border: 1px solid rgba(255, 255, 255, 0.5); padding: 8px 14px; border-radius: 14px;
          color: var(--ink); font-weight: 600;
        }
        .date-picker-glass input {
          border: none; background: transparent; color: inherit; font-family: inherit;
          font-weight: 700; font-size: 0.85rem; outline: none;
        }
        .clear-date {
          background: rgba(0, 0, 0, 0.05); border: none; width: 22px; height: 22px;
          border-radius: 50%; display: flex; align-items: center; justify-content: center;
          cursor: pointer; color: #ff4757; transition: all 0.2s;
        }
        .clear-date:hover { background: #ff4757; color: white; }

        @media (max-width: 900px) {
          .desktop-tabs { display: none !important; }
          .mobile-tabs-dropdown { display: block; }
          .cards-wrapper { grid-template-columns: 1fr; }
          .stats-row { grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 24px; }
          .stat-card { padding: 12px 6px; flex-direction: column; gap: 4px; text-align: center; border-radius: 12px; align-items: center; justify-content: center; }
          .stat-card::before { top: 0; left: 0; width: 100%; height: 3px; }
          .stat-icon { width: 32px; height: 32px; border-radius: 10px; }
          .stat-icon svg { width: 16px !important; height: 16px !important; }
          .stat-data { align-items: center; }
          .stat-label { font-size: 0.5rem; letter-spacing: 0; line-height: 1.1; margin-bottom: 2px; }
          .stat-value { font-size: 1.2rem; }
          .controls-row { flex-direction: column; align-items: stretch; gap: 12px; }
          .page-header h1 { font-size: 1.5rem; }
          .page-header p { font-size: 0.85rem; }
          .filter-bar { flex-direction: column; gap: 12px; align-items: stretch; padding: 16px; margin-bottom: 20px; }
          .search-pill { max-width: 100%; padding: 0 12px; }
          .filter-actions { flex-wrap: wrap; justify-content: flex-start; gap: 8px; }
          .date-picker-glass, .select-glass { flex: 1; min-width: 110px; padding: 6px 10px; font-size: 0.8rem; }
          .lpo-select-custom { flex: 1; min-width: 140px; }
        }

        @media (max-width: 700px) {
          .content-container { padding: 16px 12px 100px; }
          .timeline-manifest { padding-left: 40px; }
          .timeline-rail { left: 14px; }
          .timeline-node { left: -48px; }
          .node-inner { width: 32px; height: 32px; border-radius: 8px; }
          .timeline-content-card { padding: 14px; border-radius: 20px; }
          .card-header { margin-bottom: 10px; gap: 8px; }
          .company-name { font-size: 1rem; }
          .contact-details { gap: 4px; margin-bottom: 8px; }
          .contact-row { font-size: 0.7rem; }
          .location-info { font-size: 0.75rem; margin-top: 2px; }
          .date-badge { font-size: 0.65rem; padding: 4px 12px; }
          .card-meta { flex-wrap: wrap; gap: 8px; padding: 12px 0; margin-top: 12px; margin-bottom: 8px; }
          .meta-pill { font-size: 0.7rem; gap: 4px; }
          .job-ref { width: 100%; margin: 0; font-size: 0.6rem; }
          .card-actions { padding-top: 12px; border-top: 1px solid rgba(26,61,51,0.03); }
          .mini-chat { padding: 8px 12px; font-size: 0.75rem; }
          .mini-action span, .mini-chat span { display: none; }
          .mini-action, .mini-chat { width: 32px; height: 32px; justify-content: center; padding: 0; border-radius: 10px; }
        }

        .header-meta-group { display: flex; align-items: center; gap: 12px; }
        .expand-icon { color: var(--ink-soft); opacity: 0.6; transition: all 0.2s; }
        .card-header:hover .expand-icon { transform: scale(1.1); opacity: 1; color: var(--ink); }

        .job-stops-container {
          margin-top: 20px; padding-top: 20px; border-top: 1px solid rgba(0,0,0,0.03);
          position: relative; padding-left: 24px;
        }
        .stops-visual-line {
          position: absolute; left: 7px; top: 30px; bottom: 30px; width: 2px;
          background: rgba(26, 61, 51, 0.08); border-radius: 2px;
        }
        .stop-entry {
          display: flex; gap: 16px; margin-bottom: 24px; position: relative;
        }
        .stop-entry:last-child { margin-bottom: 0; }
        .timeline-group:last-child { margin-bottom: 0; }

        .lpo-badge-inline {
          font-family: var(--font-ui);
          font-size: 0.6rem;
          font-weight: 700;
          color: var(--gold);
          background: rgba(234, 240, 68, 0.1);
          padding: 2px 8px;
          border-radius: 6px;
          text-transform: uppercase;
          letter-spacing: 0.05em;
        }
        .stop-node {
          width: 16px; height: 16px; border-radius: 50%; background: white;
          border: 3px solid var(--offwhite); z-index: 2; margin-top: 4px;
          box-shadow: 0 4px 10px rgba(26,61,51,0.1);
        }
        .stop-node.pickup { border-color: var(--ink); }
        .stop-node.delivery { border-color: var(--gold); }
        
        .stop-details { flex: 1; }
        .stop-type-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
        .type-pill { font-family: var(--font-ui); font-size: 0.55rem; font-weight: 500; color: var(--ink-soft); text-transform: uppercase; letter-spacing: 0.16em; }
        .stop-seq { font-family: var(--font-ui); font-size: 0.6rem; color: var(--ink-soft); opacity: 0.4; font-weight: 500; letter-spacing: 0.05em; }
        .stop-loc-name { font-weight: 800; color: var(--ink); font-size: 0.9rem; }
        .stop-addr { font-size: 0.75rem; color: var(--ink-soft); font-weight: 600; margin-top: 2px; }
        
        .stop-action-group {
          display: flex;
          align-items: center;
          gap: 12px;
          align-self: flex-start;
        }

        .stop-status-pill {
          font-size: 0.6rem;
          font-weight: 800;
          color: var(--ink-soft);
          opacity: 0.6;
          text-transform: uppercase;
          background: rgba(0,0,0,0.03);
          padding: 4px 8px;
          border-radius: 6px;
        }
        
        .stop-status-pill.completed {
          background: var(--cream-warm);
          color: var(--ink);
        }

        .btn-complete-stop {
          background: transparent;
          border: none;
          color: var(--ink);
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 0.2s;
          padding: 4px;
        }
        .btn-complete-stop:hover {
          transform: scale(1.2);
          color: var(--ink);
        }

        .legacy-hint { padding: 20px; text-align: center; color: var(--ink-soft); opacity: 0.6; font-size: 0.8rem; font-weight: 600; font-style: italic; }

        .fade-in { animation: fadeIn 0.3s ease-out; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(5px); } to { opacity: 1; transform: translateY(0); } }

        /* Modal Styles */
        .modal-overlay {
          position: fixed; top: 0; left: 0; right: 0; bottom: 0;
          background: rgba(26, 61, 51, 0.4); backdrop-filter: blur(8px);
          display: none; align-items: center; justify-content: center; z-index: 2000;
          padding: 24px;
        }
        .modal-overlay.active { display: flex; }
        .modal-content { width: 100%; max-width: 550px; padding: 32px; position: relative; }
        .modal-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
        .header-title { display: flex; align-items: center; gap: 12px; color: var(--ink); }
        .header-title h2 { font-size: 1.25rem; font-weight: 800; margin: 0; }
        .close-btn { background: transparent; border: none; color: var(--ink-soft); opacity: 0.6; cursor: pointer; }

        .schedule-info-summary { background: var(--offwhite); padding: 20px; border-radius: 20px; margin-bottom: 32px; }
        .m-company { font-weight: 800; color: var(--ink); font-size: 1.1rem; margin-bottom: 4px; }
        .m-address { display: flex; align-items: center; gap: 8px; font-size: 0.8rem; color: var(--ink-soft); font-weight: 600; }

        .mgmt-section { margin-bottom: 32px; }
        .m-label { display: block; font-size: 0.75rem; font-weight: 800; text-transform: uppercase; color: var(--ink-soft); opacity: 0.6; margin-bottom: 8px; letter-spacing: 0.5px; }
        .m-hint { font-size: 0.8rem; color: var(--ink-soft); margin-bottom: 16px; line-height: 1.4; }

        .m-frequency-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; }
        .m-freq-pill { padding: 12px; border-radius: 12px; border: 1px solid var(--cream-warm); background: white; font-weight: 700; color: var(--ink-soft); cursor: pointer; transition: all 0.2s; }
        .m-freq-pill.active { background: var(--ink); color: white; border-color: var(--ink); }

        .occurrences-list { display: flex; flex-direction: column; gap: 10px; }
        .occ-row { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; background: white; border: 1px solid var(--cream-warm); border-radius: 14px; }
        .occ-row.skipped { background: var(--cream-warm); border-color: var(--danger); opacity: 0.7; }
        .occ-date { display: flex; align-items: center; gap: 10px; font-size: 0.9rem; font-weight: 700; color: var(--ink); }
        .occ-date svg { color: var(--ink-soft); opacity: 0.6; }
        .skip-toggle { padding: 6px 14px; border-radius: 50px; font-size: 0.65rem; font-weight: 800; border: 1px solid var(--cream-warm); background: white; color: var(--ink-soft); cursor: pointer; }
        .skip-toggle.active { background: var(--danger); color: white; border-color: var(--danger); }

        .modal-danger-zone { border-top: 1px solid var(--cream-warm); padding-top: 24px; margin-top: 10px; }
        .btn-danger-outline { width: 100%; padding: 14px; border-radius: 14px; border: 1px solid var(--danger); color: var(--danger); background: transparent; font-weight: 800; display: flex; align-items: center; justify-content: center; gap: 10px; cursor: pointer; transition: all 0.2s; }
        .btn-danger-outline:hover { background: var(--cream-warm); }

        .manage-schedule { width: 100%; margin-bottom: 8px; border: 1px solid rgba(26, 61, 51, 0.1) !important; background: white !important; color: var(--ink) !important; }
        .manage-schedule:hover { background: var(--offwhite) !important; border-color: var(--ink) !important; }

        /* Communication Modal Specific */
        .comm-textarea {
          width: 100%;
          padding: 16px;
          border-radius: 16px;
          border: 1px solid rgba(26, 61, 51, 0.1);
          background: white;
          font-family: var(--font-body);
          font-size: 0.9rem;
          resize: none;
          margin-bottom: 24px;
          transition: all 0.2s;
        }
        .comm-textarea:focus {
          border-color: var(--ink);
          box-shadow: 0 0 0 3px rgba(26, 61, 51, 0.05);
          outline: none;
        }
        .modal-actions {
          display: flex;
          justify-content: flex-end;
          gap: 12px;
        }
        .spin {
          animation: spin 1s linear infinite;
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        .live-chat-highlight { background: var(--ink) !important; color: white !important; border: none !important; box-shadow: 0 4px 12px rgba(26, 61, 51, 0.2); }
        .live-chat-highlight:hover { transform: translateY(-2px); box-shadow: 0 6px 16px rgba(26, 61, 51, 0.3); }

        .zee-details-section {
          margin: 24px 24px 24px 44px;
          padding: 24px;
          background: rgba(255, 255, 255, 0.4);
          border-radius: 24px;
          border: 1px solid rgba(255, 255, 255, 0.6);
          backdrop-filter: blur(10px);
        }
        .zee-section-header {
          display: flex;
          align-items: center;
          gap: 10px;
          margin-bottom: 20px;
          color: var(--ink);
        }
        .zee-section-header h4 {
          margin: 0;
          font-family: var(--font-headings);
          font-size: 0.85rem;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 1px;
          opacity: 0.7;
        }
        .zee-list {
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        .zee-item {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 20px;
          border-radius: 20px;
          background: white;
          border: 1px solid rgba(26, 61, 51, 0.03);
          box-shadow: 0 4px 15px rgba(0, 0, 0, 0.02);
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        }
        .zee-item:hover {
          transform: translateX(8px) scale(1.01);
          border-color: var(--gold);
          box-shadow: 0 10px 25px rgba(212, 175, 55, 0.1);
        }
        .zee-info {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .zee-name {
          font-weight: 800;
          color: var(--ink);
          font-size: 1rem;
          letter-spacing: -0.01em;
        }
        .zee-contacts {
          display: flex;
          gap: 16px;
          font-size: 0.8rem;
          color: var(--ink-soft);
          font-weight: 500;
        }
        .zee-contact-text {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .zee-actions {
          display: flex;
          gap: 12px;
        }
        .zee-btn {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 10px 20px;
          border-radius: 14px;
          font-size: 0.8rem;
          font-weight: 800;
          text-decoration: none;
          transition: all 0.2s;
        }
        .zee-btn.email {
          background: var(--offwhite);
          color: var(--ink);
          border: 1px solid rgba(26, 61, 51, 0.08);
        }
        .zee-btn.sms {
          background: var(--ink);
          color: white;
          box-shadow: 0 4px 12px rgba(26, 61, 51, 0.15);
        }
        .zee-btn:hover {
          transform: translateY(-2px);
          filter: brightness(1.1);
        }

        .card-zee-list {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin-top: 12px;
        }
        .card-zee-item {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 6px 12px;
          background: rgba(26, 61, 51, 0.04);
          border: 1px solid rgba(26, 61, 51, 0.08);
          border-radius: 50px;
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        }
        .card-zee-item:hover {
          background: white;
          border-color: var(--gold);
          transform: translateY(-2px);
          box-shadow: 0 6px 15px rgba(212, 175, 55, 0.1);
        }
        .zee-main-label {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 0.65rem;
          font-weight: 800;
          color: var(--ink);
          text-transform: uppercase;
          letter-spacing: 0.8px;
        }
        .zee-main-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          padding-left: 10px;
          border-left: 1px solid rgba(26, 61, 51, 0.1);
        }
        .zee-action-link {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 24px;
          height: 24px;
          border-radius: 50%;
          background: white;
          color: var(--ink-soft);
          transition: all 0.2s;
          border: 1px solid rgba(26, 61, 51, 0.05);
        }
        .zee-action-link:hover {
          background: var(--ink);
          color: white;
          transform: scale(1.15);
          border-color: var(--ink);
        }

        /* NetSuite Sync Badge */
        .ns-sync-badge {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 4px 10px;
          border-radius: 50px;
          font-size: 0.7rem;
          font-weight: 700;
          letter-spacing: 0.3px;
          text-transform: uppercase;
          transition: all 0.2s ease;
        }
        .ns-sync-badge.synced {
          background: rgba(39, 110, 89, 0.12);
          color: #1a5a43;
          border: 1px solid rgba(39, 110, 89, 0.25);
        }
        .ns-sync-badge.unsynced {
          background: rgba(220, 107, 30, 0.12);
          color: #b85412;
          border: 1px solid rgba(220, 107, 30, 0.3);
        }

        /* Sync NetSuite Button */
        .btn-sync-netsuite {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 8px 16px;
          border-radius: 12px;
          font-size: 0.75rem;
          font-weight: 800;
          letter-spacing: 0.5px;
          background: #b85412;
          color: white;
          border: none;
          cursor: pointer;
          transition: all 0.2s ease;
          box-shadow: 0 4px 10px rgba(184, 84, 18, 0.2);
        }
        .btn-sync-netsuite:hover:not(:disabled) {
          background: #9a440c;
          transform: translateY(-2px);
          box-shadow: 0 6px 14px rgba(184, 84, 18, 0.3);
        }
        .btn-sync-netsuite:disabled {
          opacity: 0.65;
          cursor: not-allowed;
        }

        /* Recreate For Today Button */
        .btn-recreate-today {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 8px 16px;
          border-radius: 12px;
          font-size: 0.75rem;
          font-weight: 800;
          letter-spacing: 0.5px;
          background: var(--ink);
          color: white;
          border: none;
          cursor: pointer;
          transition: all 0.2s ease;
          box-shadow: 0 4px 12px rgba(26, 61, 51, 0.2);
        }
        .btn-recreate-today:hover:not(:disabled) {
          transform: translateY(-2px);
          filter: brightness(1.15);
          box-shadow: 0 6px 16px rgba(26, 61, 51, 0.3);
        }
        .btn-recreate-today:disabled {
          opacity: 0.65;
          cursor: not-allowed;
        }

        .recreated-indicator-pill {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 8px;
          border-radius: 8px;
          font-family: var(--font-ui);
          font-size: 0.58rem;
          font-weight: 800;
          letter-spacing: 0.05em;
          text-transform: uppercase;
          background: rgba(39, 174, 96, 0.12);
          color: #27ae60;
          border: 1px solid rgba(39, 174, 96, 0.25);
        }

        /* Proof of Delivery (POD) Styles */
        .pod-badge {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 3px 8px;
          border-radius: 8px;
          font-family: var(--font-ui);
          font-size: 0.58rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          cursor: pointer;
          transition: all 0.2s ease;
        }

        .pod-badge.available {
          background: rgba(34, 197, 94, 0.12);
          color: #16a34a;
          border: 1px solid rgba(34, 197, 94, 0.35);
          box-shadow: 0 2px 6px rgba(34, 197, 94, 0.15);
        }

        .pod-badge.available:hover {
          background: #16a34a;
          color: white;
          transform: translateY(-1px);
          box-shadow: 0 4px 10px rgba(34, 197, 94, 0.3);
        }

        .pod-badge.upload-prompt {
          background: rgba(9, 92, 123, 0.08);
          color: #095c7b;
          border: 1px dashed rgba(9, 92, 123, 0.35);
        }

        .pod-badge.upload-prompt:hover {
          background: #095c7b;
          color: white;
          border-style: solid;
          transform: translateY(-1px);
        }

        .pod-details-section {
          margin: 16px 24px 16px 44px;
          padding: 16px 20px;
          background: rgba(255, 255, 255, 0.45);
          border-radius: 18px;
          border: 1px solid rgba(255, 255, 255, 0.7);
          backdrop-filter: blur(8px);
        }

        .pod-section-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 12px;
        }

        .pod-title-group {
          display: flex;
          align-items: center;
          gap: 8px;
          color: var(--ink);
        }

        .pod-title-group h4 {
          margin: 0;
          font-family: var(--font-headings);
          font-size: 0.85rem;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.8px;
        }

        .pod-count-badge {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 2px 8px;
          border-radius: 20px;
          font-size: 0.68rem;
          font-weight: 700;
          background: rgba(34, 197, 94, 0.12);
          color: #16a34a;
          border: 1px solid rgba(34, 197, 94, 0.25);
        }

        .btn-pod-inline-action {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 5px 12px;
          border-radius: 8px;
          font-size: 0.72rem;
          font-weight: 700;
          background: #095c7b;
          color: white;
          border: none;
          cursor: pointer;
          transition: all 0.2s;
        }

        .btn-pod-inline-action:hover {
          background: #0d7ba5;
          transform: translateY(-1px);
        }

        .pod-inline-gallery {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }

        .pod-inline-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
          gap: 10px;
        }

        .pod-inline-card {
          position: relative;
          height: 80px;
          border-radius: 12px;
          overflow: hidden;
          cursor: pointer;
          border: 1px solid rgba(0, 0, 0, 0.08);
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);
          transition: all 0.2s;
        }

        .pod-inline-card:hover {
          transform: translateY(-2px) scale(1.02);
          box-shadow: 0 6px 16px rgba(9, 92, 123, 0.2);
          border-color: #095c7b;
        }

        .pod-inline-img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }

        .pod-inline-overlay {
          position: absolute;
          inset: 0;
          background: rgba(9, 92, 123, 0.65);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          color: white;
          font-size: 0.65rem;
          font-weight: 700;
          opacity: 0;
          transition: opacity 0.2s;
          gap: 2px;
        }

        .pod-inline-card:hover .pod-inline-overlay {
          opacity: 1;
        }

        .pod-inline-time {
          position: absolute;
          bottom: 4px;
          left: 4px;
          right: 4px;
          background: rgba(0, 0, 0, 0.6);
          color: white;
          padding: 2px 4px;
          border-radius: 4px;
          font-size: 0.58rem;
          font-weight: 600;
          text-align: center;
          backdrop-filter: blur(2px);
        }

        .pod-inline-notes {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 0.78rem;
          color: var(--ink-soft);
          font-style: italic;
          background: rgba(255, 255, 255, 0.6);
          padding: 6px 12px;
          border-radius: 8px;
          border: 1px solid rgba(0, 0, 0, 0.04);
        }

        .pod-inline-empty {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 12px 16px;
          background: rgba(0, 0, 0, 0.02);
          border-radius: 12px;
          border: 1px dashed rgba(0, 0, 0, 0.08);
          font-size: 0.78rem;
          color: var(--ink-soft);
          opacity: 0.8;
        }

        .pod-empty-icon {
          color: var(--gold);
          flex-shrink: 0;
        }

        .btn-pod-mini-upload {
          margin-left: auto;
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px 10px;
          border-radius: 6px;
          font-size: 0.68rem;
          font-weight: 700;
          background: #095c7b;
          color: white;
          border: none;
          cursor: pointer;
        }

        .btn-view-pod {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 8px 16px;
          border-radius: 12px;
          font-size: 0.75rem;
          font-weight: 800;
          letter-spacing: 0.5px;
          background: linear-gradient(135deg, #10b981, #059669);
          color: white;
          border: none;
          cursor: pointer;
          transition: all 0.2s ease;
          box-shadow: 0 4px 12px rgba(16, 185, 129, 0.25);
        }

        .btn-view-pod:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 16px rgba(16, 185, 129, 0.35);
          filter: brightness(1.08);
        }

        .btn-upload-pod {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 8px 16px;
          border-radius: 12px;
          font-size: 0.75rem;
          font-weight: 800;
          letter-spacing: 0.5px;
          background: #095c7b;
          color: white;
          border: none;
          cursor: pointer;
          transition: all 0.2s ease;
          box-shadow: 0 4px 12px rgba(9, 92, 123, 0.2);
        }

        .btn-upload-pod:hover {
          background: #0d7ba5;
          transform: translateY(-2px);
          box-shadow: 0 6px 16px rgba(9, 92, 123, 0.3);
        }
      `}</style>
    </div>
  );
};

export default Dashboard;
