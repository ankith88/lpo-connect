import React, { useEffect, useState, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { 
  doc, 
  updateDoc, 
  addDoc, 
  deleteDoc,
  collection, 
  onSnapshot,
  arrayUnion,
  query,
  where,
  getDocs,
  serverTimestamp
} from 'firebase/firestore';
import { 
  Building2, 
  MapPin, 
  Clock, 
  Truck, 
  ChevronLeft, 
  MessageSquare, 
  Send,
  XCircle,
  CheckCircle2,
  Copy,
  Phone,
  Mail,
  User as UserIcon,
  Zap,
  Info,
  Camera,
  Upload,
  Eye
} from 'lucide-react';
import CustomDatePicker from '../../components/CustomDatePicker';
import LoadingScreen from '../../components/LoadingScreen';
import AcceptingProgress from '../../components/AcceptingProgress';
import PodModal from '../../components/PodModal';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../../firebase/config';
import { useLpo } from '../../context/LpoContext';
import { formatDateForInput, parseLocalDate, getDayName } from '../../utils/scheduling';
import { requestNotificationPermission, saveTokenToFirestore, onForegroundMessage } from '../../utils/notifications';

const RequestPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { lpo, userData, user, loading: lpoLoading, isAdmin: isContextAdmin, isRealAdmin, isImpersonating } = useLpo();
  const isAdmin = isContextAdmin || isRealAdmin;
  const [request, setRequest] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [isAcceptingTc, setIsAcceptingTc] = useState(false);
  const [isAccepting, setIsAccepting] = useState(false);
  const [acceptProgress, setAcceptProgress] = useState(0);
  const [acceptStatus, setAcceptStatus] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [hasNewMessage, setHasNewMessage] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const zeeParam = searchParams.get('zee');
  const [franchisees, setFranchisees] = useState<{id: string, name: string}[]>([]);
  
  // Rejection Modal State
  const [isRejectModalOpen, setIsRejectModalOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectNotes, setRejectNotes] = useState('');

  // Reprocess State
  const [newDate, setNewDate] = useState('');
  const [newTime, setNewTime] = useState('');

  // Propose New Time Modal State
  const [isTimeModalOpen, setIsTimeModalOpen] = useState(false);
  const [proposedTime, setProposedTime] = useState('');

  // Accept with Tentative Time Modal State
  const [isAcceptModalOpen, setIsAcceptModalOpen] = useState(false);
  const [tentativeTime, setTentativeTime] = useState('');

  // Proof of Delivery (POD) State
  const [isPodModalOpen, setIsPodModalOpen] = useState(false);
  const [podModalMode, setPodModalMode] = useState<'upload' | 'view'>('view');
  const [podInitialPhotoIndex, setPodInitialPhotoIndex] = useState(0);

  const handleOpenPod = (mode: 'upload' | 'view' = 'view', photoIndex: number = 0) => {
    setPodModalMode(mode);
    setPodInitialPhotoIndex(photoIndex);
    setIsPodModalOpen(true);
  };

  const handlePodSuccess = (updatedJob: any) => {
    if (!updatedJob) return;
    setRequest((prev: any) => prev ? { ...prev, ...updatedJob } : prev);
  };

  // Identity: If lpo exists and not admin, person is the LPO User.
  // If admin (or admin impersonating an LPO), they have administrative control (can act as operator/admin).
  // Otherwise, they are an External User.
  const isLpoUser = !!lpo && !isAdmin;
  const isExternalUser = !lpo && !isAdmin;

  const today = formatDateForInput(new Date());
  const isHistory = request?.date < today;

  useEffect(() => {
    if (!id) return;

    // Use onSnapshot for real-time chat
    const unsubscribe = onSnapshot(doc(db, 'requests', id), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        setRequest({ id: docSnap.id, ...data });
      } else {
        setError("Request not found or has been deleted.");
      }
      setLoading(false);
    }, (err) => {
      console.error("Error fetching request:", err);
      setError("Error loading request details.");
      setLoading(false);
    });

    return () => unsubscribe();
  }, [id, lpo]);

  // Fetch full customer details for franchisee list
  useEffect(() => {
    if (!id || !request?.lpo_id || !request?.netsuiteCustomerId) return;

    const fetchCustomer = async () => {
      try {
        let list: { id: string; name: string }[] = [];

        if (user) {
          const custDoc = await getDocs(query(
            collection(db, `lpo/${request.lpo_id}/customers`),
            where('customerInternalId', '==', request.netsuiteCustomerId)
          ));

          if (!custDoc.empty) {
            const data = custDoc.docs[0].data();
            const ids = (data.franchisee || "").split(',').map((s: string) => s.trim()).filter(Boolean);
            const names = (data.franchiseeText || "").split(',').map((s: string) => s.trim()).filter(Boolean);

            list = ids.map((fid: string, index: number) => ({
              id: fid,
              name: names[index] || fid
            }));
          }
        } else {
          const getFranchisees = httpsCallable<{ requestId: string }, { franchisees: { id: string; name: string }[] }>(
            functions,
            'getPublicRequestFranchisees'
          );
          const result = await getFranchisees({ requestId: id });
          list = result.data?.franchisees || [];
        }

        if (list.length > 0) {
          setFranchisees(list);

          // Default zee for operator or admin if missing
          if ((isLpoUser || isAdmin) && !zeeParam) {
            setSearchParams({ zee: list[0].id }, { replace: true });
          }
        }
      } catch (err) {
        console.error("Error fetching customer details:", err);
      }
    };

    fetchCustomer();
  }, [id, user, request?.lpo_id, request?.netsuiteCustomerId, isLpoUser, isAdmin, zeeParam, setSearchParams]);

  useEffect(() => {
    // Request notification permission and save token
    const setupNotifications = async () => {
      const token = await requestNotificationPermission();
      if (token) {
        if ((isLpoUser || isAdmin) && userData?.uid && !isImpersonating) {
          saveTokenToFirestore(token, 'operator', userData.uid); 
        } else if (!isLpoUser && !isAdmin && id) {
          saveTokenToFirestore(token, 'customer', id);
        }
      }
    };

    setupNotifications();
    onForegroundMessage();

    // Setup audio
    audioRef.current = new Audio('https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3');
    audioRef.current.volume = 0.5;

    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, [id, isLpoUser, userData, lpo]);

  // Tab Title Pulsing Logic
  useEffect(() => {
    let interval: any;
    if (hasNewMessage && document.hidden) {
      const originalTitle = document.title;
      let showAlt = false;
      interval = setInterval(() => {
        document.title = showAlt ? `(1) New Message!` : originalTitle;
        showAlt = !showAlt;
      }, 1000);
    }

    return () => {
      if (interval) clearInterval(interval);
      document.title = "LPO.PLUS | Job Coordination";
    };
  }, [hasNewMessage]);

  // Clear new message state when user clicks on page
  useEffect(() => {
    const handleFocus = () => {
      setHasNewMessage(false);
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, []);

  // Play sound when chat length increases (if not the sender)
  useEffect(() => {
    if (!request?.chat) return;
    const lastMsg = request.chat[request.chat.length - 1];
    if (!lastMsg) return;

    // If a new message arrived from the OTHER person
    const isFromOther = ((isLpoUser || isAdmin) && lastMsg.sender === 'user') || (!isLpoUser && !isAdmin && lastMsg.sender === 'operator');
    
    if (isFromOther) {
      if (audioRef.current) {
        audioRef.current.play().catch(e => console.log("Audio play blocked by browser", e));
      }
      if (document.hidden) {
        setHasNewMessage(true);
      }
    }
  }, [request?.chat?.length, isLpoUser, isAdmin]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [request?.chat]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!message.trim() || !id) return;

    const newMessage = {
      sender: (isLpoUser || isAdmin) ? 'operator' : 'user',
      text: message.trim(),
      timestamp: new Date().toISOString(),
      zee: zeeParam || null
    };

    try {
      await updateDoc(doc(db, 'requests', id), {
        chat: arrayUnion(newMessage)
      });
      setMessage('');
    } catch (err) {
      console.error("Error sending message:", err);
    }
  };

  const handleCancelRequest = async () => {
    if (!request || !id) return;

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
          text: `Job cancelled by ${isAdmin ? 'Admin' : (isLpoUser ? 'MailPlus LPO' : 'Franchisee')}.`,
          timestamp: new Date().toISOString()
        };

        await updateDoc(doc(db, 'requests', id), {
          status: 'cancelled',
          cancelledAt: new Date().toISOString(),
          cancelledBy: isAdmin ? 'admin' : (isLpoUser ? 'operator' : 'customer'),
          cancelledByUserId: userData?.uid || 'unknown',
          cancelledByUserName: userData?.first_name || (isAdmin ? 'Admin' : (isLpoUser ? 'operator' : 'customer')),
          chat: arrayUnion(sysMessage)
        });

        alert("Job cancelled successfully.");
      } catch (err) {
        console.error("Error cancelling job:", err);
        alert("Failed to cancel job. Please try again.");
      } finally {
        setLoading(false);
      }
    }
  };

  const handleAcceptTcOnBehalf = async () => {
    if (!isAdmin || !request) return;
    const companyName = request.customer?.company || "the customer";
    if (!window.confirm(`Accept Terms & Conditions on behalf of "${companyName}"?\n\nThis will mark the customer as Active and transition this request to Pending.`)) {
      return;
    }

    setIsAcceptingTc(true);
    try {
      const adminName = userData?.first_name 
        ? `${userData.first_name} ${userData.last_name || ''}`.trim() 
        : (user?.displayName || user?.email || 'Admin');
      const adminRole = userData?.role === 'superadmin' ? 'Super Admin' : 'Admin';
      const adminEmail = user?.email || userData?.email || '';

      const targetLpoId = request.lpo_id || lpo?.id;
      if (targetLpoId) {
        const custColl = collection(db, `lpo/${targetLpoId}/customers`);
        const custId = request.netsuiteCustomerId || request.customer?.netsuiteId;
        let custDocs: any[] = [];

        if (custId) {
          const q1 = query(custColl, where('companyId', 'in', [custId.toString(), Number(custId)]));
          const snap1 = await getDocs(q1);
          if (!snap1.empty) {
            custDocs = snap1.docs;
          } else {
            const q2 = query(custColl, where('customerInternalId', 'in', [custId.toString(), Number(custId)]));
            const snap2 = await getDocs(q2);
            if (!snap2.empty) custDocs = snap2.docs;
          }
        }

        if (custDocs.length === 0 && request.customer?.company) {
          const q3 = query(custColl, where('companyName', '==', request.customer.company));
          const snap3 = await getDocs(q3);
          if (!snap3.empty) {
            custDocs = snap3.docs;
          } else {
            const q4 = query(custColl, where('company_name', '==', request.customer.company));
            const snap4 = await getDocs(q4);
            if (!snap4.empty) custDocs = snap4.docs;
          }
        }

        if (custDocs.length === 0 && request.customer?.email) {
          const q5 = query(custColl, where('customerEmail', '==', request.customer.email));
          const snap5 = await getDocs(q5);
          if (!snap5.empty) {
            custDocs = snap5.docs;
          } else {
            const q6 = query(custColl, where('email', '==', request.customer.email));
            const snap6 = await getDocs(q6);
            if (!snap6.empty) custDocs = snap6.docs;
          }
        }

        for (const cDoc of custDocs) {
          await updateDoc(cDoc.ref, {
            status: 'Active',
            termsAccepted: true,
            tcAccepted: true,
            tcAcceptedOnBehalf: true,
            tcAcceptedBy: adminName,
            tcAcceptedByEmail: adminEmail,
            tcAcceptedByRole: adminRole,
            tcAcceptedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
      }

      const sysMessage = {
        id: Date.now().toString(),
        sender: 'system',
        text: `Terms & Conditions accepted on behalf of ${companyName} by ${adminName} (${adminRole}). Request moved to Pending.`,
        timestamp: new Date().toISOString()
      };

      await updateDoc(doc(db, 'requests', request.id), {
        status: 'pending',
        activatedAt: serverTimestamp(),
        activationReason: `T&C accepted on behalf of customer by ${adminName} (${adminRole})`,
        tcAcceptedOnBehalf: true,
        tcAcceptedBy: adminName,
        tcAcceptedByEmail: adminEmail,
        tcAcceptedByRole: adminRole,
        tcAcceptedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        chat: arrayUnion(sysMessage)
      });

      setRequest((prev: any) => ({
        ...prev,
        status: 'pending',
        activationReason: `T&C accepted on behalf of customer by ${adminName} (${adminRole})`,
        tcAcceptedOnBehalf: true,
        tcAcceptedBy: adminName
      }));

      alert(`Success! Terms & Conditions accepted on behalf of "${companyName}". The request has been moved to Pending.`);
    } catch (error) {
      console.error("Error accepting T&C on behalf of customer:", error);
      alert("Failed to accept Terms & Conditions. Please try again.");
    } finally {
      setIsAcceptingTc(false);
    }
  };

  const handleAccept = async () => {
    if (!request) return;
    if (isLpoUser && !lpo && !isAdmin) return;

    const lpoId = lpo?.id || request.lpo_id;
    if (!lpoId) {
      alert("Error: LPO information missing for this request.");
      return;
    }

    if (request.status === 'awaiting-activation') {
      alert("This customer is still awaiting T&C activation. You cannot accept the job until they are Active.");
      return;
    }

    if (request.status === 'new-time-proposed' && isLpoUser && !isAdmin) {
      // Bypass modal if accepting a proposed time as a regular LPO user
      confirmAccept(request.preferredTime);
    } else {
      setIsAcceptModalOpen(true);
    }
  };

  const confirmAccept = async (overrideTime?: string) => {
    const timeToUse = overrideTime || tentativeTime;
    if (!request || !timeToUse) {
      alert("Please provide a tentative service time.");
      return;
    }

    const lpoId = lpo?.id || request.lpo_id;
    setIsAcceptModalOpen(false);
    setIsAccepting(true);
    setAcceptProgress(5);
    setAcceptStatus("Initializing acceptance flow...");

    try {
      // 1. Create Job or Scheduled Template
      const today = formatDateForInput(new Date());
      let finalJobId = "";
      const netsuiteCustomerId = request.netsuiteCustomerId || request.customer?.netsuiteId || "";
      
      setAcceptProgress(15);
      setAcceptStatus("Analyzing service requirements...");

      let serviceInternalId = '';
      let serviceRate = '';
      let templateRef: any = null;
      let jobDocRef: any = null;

      if (request.jobType === 'scheduled') {
        // 1.1 Fetch Service Metadata from Customer Record
        setAcceptStatus("Fetching customer service metadata...");
        
        try {
          const custQ = query(
            collection(db, `lpo/${lpoId}/customers`),
            where('companyName', '==', request.customer.company)
          );
          const custSnap = await getDocs(custQ);
          if (!custSnap.empty) {
            const c = custSnap.docs[0].data();
            if (request.service === 'lpo-to-site') {
              serviceInternalId = c.lpoServiceAMPOInternalID || '';
              serviceRate = c.lpoServiceAMPORate || '';
            } else if (request.service === 'site-to-lpo') {
              serviceInternalId = c.lpoServicePMPOInternalID || '';
              serviceRate = c.lpoServicePMPORate || '';
            } else if (request.service === 'round-trip') {
              serviceInternalId = c.lpoServiceAMPOPMPOInternalID || '';
              serviceRate = c.lpoServiceAMPOPMPORate || '';
            }
          }
        } catch (err) {
          console.error("Error fetching customer service metadata:", err);
        }

        setAcceptProgress(35);
        setAcceptStatus("Generating recurring schedule template...");

        // Save template
        const { id: _, ...requestData } = request;
        templateRef = await addDoc(collection(db, 'scheduled_jobs'), {
          ...requestData,
          lpo_id: lpoId,
          status: 'awaiting-driver',
          serviceInternalId,
          serviceRate,
          createdAt: new Date(),
          originalRequestId: request.id,
          operatorNetSuiteId: null,
          operatorName: null,
          operatorEmail: null,
          operatorPhone: null,
          jobAcceptedCustInternalId: zeeParam || request.jobAcceptedCustInternalId || null,
          tentativeTime: timeToUse
        });
        
        console.log("Created scheduled_jobs template:", templateRef.id);
        finalJobId = templateRef.id;
        
        // Check if today matches frequency to immediately generate first instance
        const todayDayName = getDayName(new Date());
        if (request.date <= today && request.frequency?.includes(todayDayName)) {
          setAcceptProgress(50);
          setAcceptStatus("Creating first job instance...");
          jobDocRef = await addDoc(collection(db, 'jobs'), {
            ...requestData,
            lpo_id: lpoId,
            status: 'awaiting-driver',
            syncedWithNetSuite: false,
            serviceInternalId,
            serviceRate,
            createdAt: new Date(),
            jobType: 'scheduled_instance',
            scheduledJobId: templateRef.id,
            date: today,
            originalRequestId: request.id,
            operatorNetSuiteId: null,
            operatorName: null,
            operatorEmail: null,
            operatorPhone: null,
            jobAcceptedCustInternalId: zeeParam || request.jobAcceptedCustInternalId || null,
            tentativeTime: timeToUse
          });
          console.log("Created immediate job instance:", jobDocRef.id);
          finalJobId = jobDocRef.id;
        }
      } else {
        // Normal one-off job
        // 1.2 Fetch Service Metadata for one-off job
        setAcceptStatus("Fetching customer service metadata...");
        
        try {
          const custQ = query(
            collection(db, `lpo/${lpoId}/customers`),
            where('companyName', '==', request.customer.company)
          );
          const custSnap = await getDocs(custQ);
          if (!custSnap.empty) {
            const c = custSnap.docs[0].data();
            if (request.service === 'lpo-to-site') {
              serviceInternalId = c.lpoServiceAMPOInternalID || '';
              serviceRate = c.lpoServiceAMPORate || '';
            } else if (request.service === 'site-to-lpo') {
              serviceInternalId = c.lpoServicePMPOInternalID || '';
              serviceRate = c.lpoServicePMPORate || '';
            } else if (request.service === 'round-trip') {
              serviceInternalId = c.lpoServiceAMPOPMPOInternalID || '';
              serviceRate = c.lpoServiceAMPOPMPORate || '';
            }
          }
        } catch (err) {
          console.error("Error fetching one-off service metadata:", err);
        }

        setAcceptProgress(45);
        setAcceptStatus("Creating job record...");

        const { id: _, ...requestData } = request;
        jobDocRef = await addDoc(collection(db, 'jobs'), {
          ...requestData,
          lpo_id: lpoId,
          status: 'awaiting-driver',
          syncedWithNetSuite: false,
          serviceInternalId,
          serviceRate,
          createdAt: new Date(),
          originalRequestId: request.id,
          operatorNetSuiteId: null,
          operatorName: null,
          operatorEmail: null,
          operatorPhone: null,
          jobAcceptedCustInternalId: zeeParam || request.jobAcceptedCustInternalId || null,
          tentativeTime: timeToUse
        });
        console.log("Created one-off job:", jobDocRef.id);
        finalJobId = jobDocRef.id;
      }

      // 1.5 NetSuite IDs Retrieval & Sync
      let currentAcceptedCustId = zeeParam || request.jobAcceptedCustInternalId || "";
      let currentServiceInternalId = serviceInternalId;

      if (finalJobId) {
        setAcceptProgress(65);
        setAcceptStatus("Retrieving authoritative NetSuite IDs...");

        const SECOND_NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2536&deploy=1&compid=1048144&ns-at=AAEJ7tMQhaB4QYR7Pw-EtSlrxcIMl2il8br6cxfmm6xmf7VP-1w";
        
        const params2536 = new URLSearchParams({
          job_id: finalJobId,
          lpo_id: lpoId,
          customer_id: netsuiteCustomerId,
          email: request.customer?.email || "",
          firstName: request.customer?.firstName || "",
          service: request.service || "",
          date: request.date || "null",
          frequency: request.jobType === 'scheduled' ? (request.frequency?.join(',') || "null") : "null",
          zee_id: currentAcceptedCustId
        });

        console.log("Triggering NetSuite Confirmation (2536) with:", Object.fromEntries(params2536));

        try {
          const res2536 = await fetch(`${SECOND_NETSUITE_API}&${params2536.toString()}`);
          const data2536 = await res2536.json();
          console.log("NetSuite Confirmation (2536) Response:", data2536);

          if (data2536.jobAcceptedCustInternalId || data2536.serviceInternalId) {
            const updates: any = {};
            if (data2536.jobAcceptedCustInternalId) {
              updates.jobAcceptedCustInternalId = data2536.jobAcceptedCustInternalId;
              currentAcceptedCustId = data2536.jobAcceptedCustInternalId;
            }
            if (data2536.serviceInternalId) {
              updates.serviceInternalId = data2536.serviceInternalId;
              currentServiceInternalId = data2536.serviceInternalId;
            }

            console.log("Updating Firestore with confirmed NetSuite IDs:", updates);
            if (templateRef) {
              await updateDoc(doc(db, 'scheduled_jobs', templateRef.id), updates);
            }
            if (jobDocRef) {
              await updateDoc(doc(db, 'jobs', jobDocRef.id), updates);
            }
            // Also update the original request for consistency
            await updateDoc(doc(db, 'requests', request.id), updates);
          }
        } catch (err) {
          console.error("NetSuite Confirmation (2536) Error:", err);
        }
      }

      // 1.6 Sync Job Instance if applicable
      if (request.date === today && jobDocRef) {
        setAcceptProgress(85);
        setAcceptStatus("Syncing job data to NetSuite...");
        const NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2529&deploy=1&compid=1048144&ns-at=AAEJ7tMQUHvAyCn2ri9BfAPTI9fsSABUWunIfqrEj4J_2hC-e3o";

        const params2529 = new URLSearchParams({
          job_id: jobDocRef.id,
          billing: request.billing || "",
          customer_id: netsuiteCustomerId,
          accepted_cust_id: currentAcceptedCustId,
          jobAcceptedCustInternalId: currentAcceptedCustId,
          instructions: request.customer?.instructions || "",
          job_type: request.jobType || "",
          lpo_id: lpoId,
          request_id: request.id,
          preferred_time: request.preferredTime || "",
          service_name: request.service || "null",
          service_internal_id: currentServiceInternalId || "null",
          date: request.date || "null",
          address2: request.customer?.address2 || ""
        });

        try {
          const res2529 = await fetch(`${NETSUITE_API}&${params2529.toString()}`);
          const data2529 = await res2529.json();
          console.log("NetSuite Sync (2529) Response:", data2529);
        } catch (err) {
          console.error("NetSuite Sync (2529) Error:", err);
        }
      }

      // 2. Add message to chat about acceptance and tentative time
      const acceptMessage = {
        sender: 'operator',
        text: `Job Accepted. Tentative service time: ${timeToUse}`,
        timestamp: new Date().toISOString(),
        zee: zeeParam || null
      };

      // 3. Update Request Status
      setAcceptProgress(95);
      setAcceptStatus("Finalizing request status...");
      await updateDoc(doc(db, 'requests', request.id), {
        status: 'awaiting-driver',
        tentativeTime: timeToUse,
        chat: arrayUnion(acceptMessage)
      });

      setAcceptProgress(100);
      setAcceptStatus("Job accepted successfully!");
      
      setTimeout(() => {
        setIsAccepting(false);
        setAcceptProgress(0);
        setTentativeTime('');
      }, 2000);
    } catch (err) {
      console.error("Error accepting job:", err);
      alert("Failed to accept job.");
      setIsAccepting(false);
    }
  };

  const handleReject = () => {
    if (!isExternalUser && !isLpoUser && !isAdmin) return;
    setIsRejectModalOpen(true);
  };

  const submitReject = async () => {
    if (!request) return;
    if (!isLpoUser && !isExternalUser && !isAdmin) return;
    if (!rejectReason || !rejectNotes.trim()) {
      alert("Please select a reason and provide notes.");
      return;
    }

    try {
      const sysMessage = {
        id: Date.now().toString(),
        sender: 'system',
        text: `Request Declined. Reason: ${rejectReason}. Notes: ${rejectNotes.trim()}`,
        timestamp: new Date().toISOString()
      };

      await updateDoc(doc(db, 'requests', request.id), {
        status: 'rejected',
        rejectionReason: rejectReason,
        rejectionNotes: rejectNotes.trim(),
        rejectedAt: new Date().toISOString(),
        rejectedBy: isAdmin ? 'admin' : (isLpoUser ? (lpo?.id || 'operator') : 'customer'),
        chat: arrayUnion(sysMessage)
      });

      // NetSuite Integration for Rejection Alert
      const NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2532&deploy=1&compid=1048144&ns-at=AAEJ7tMQboW4e_4uOdEOkAJSDSB2d-67rLJ9FX2eFCl6Rfo5vSY";
      
      const params = new URLSearchParams({
        action: 'reject',
        request_id: request.id,
        customer_id: request.netsuiteCustomerId || request.customer?.netsuiteId || "",
        lpo_id: lpo?.id || request.lpo_id || "",
        reason: rejectReason,
        notes: rejectNotes.trim(),
        zee_id: zeeParam || ""
      });

      fetch(`${NETSUITE_API}&${params.toString()}`)
        .then(res => res.json())
        .then(data => console.log("NetSuite Reject Sync:", data))
        .catch(err => console.error("NetSuite Reject Error:", err));

      setIsRejectModalOpen(false);
      setRejectReason('');
      setRejectNotes('');
    } catch (err) {
      console.error("Error rejecting job:", err);
      alert("Failed to reject job.");
    }
  };

  const handleProposeNewTime = async () => {
    if (!request || !id || !proposedTime) return;

    try {
      const sysMessage = {
        id: Date.now().toString(),
        sender: 'system',
        text: `Franchisee proposed a new 'Service at or after' time: ${proposedTime}`,
        timestamp: new Date().toISOString()
      };

      await updateDoc(doc(db, 'requests', id), {
        status: 'new-time-proposed',
        preferredTime: proposedTime,
        proposedAt: new Date().toISOString(),
        chat: arrayUnion(sysMessage)
      });

      setIsTimeModalOpen(false);
      setProposedTime('');
      alert("New time proposal sent to customer.");
    } catch (err) {
      console.error("Error proposing new time:", err);
      alert("Failed to send proposal.");
    }
  };

  const handleReprocess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!request || !id) return;
    if (!newDate) {
      alert("Please select a new date.");
      return;
    }

    try {
      const timeMsg = newTime ? ` and time: ${newTime}` : '';
      const sysMessage = {
        id: Date.now().toString(),
        sender: 'system',
        text: `Request reprocessed with new date: ${newDate}${timeMsg}`,
        timestamp: new Date().toISOString()
      };

      await updateDoc(doc(db, 'requests', id), {
        status: 'pending',
        date: newDate,
        preferredTime: newTime || request.preferredTime,
        reprocessedAt: new Date().toISOString(),
        chat: arrayUnion(sysMessage)
      });
      setNewDate('');
      setNewTime('');
    } catch (err) {
      console.error("Error reprocessing job:", err);
      alert("Failed to reprocess request.");
    }
  };

  if (loading || lpoLoading) {
    return <LoadingScreen message="Coordinating Request" />;
  }

  if (error) {
    return (
      <div className="request-page-error">
         <div className="error-card glass">
            <XCircle size={64} color="#ff4757" />
            <h2>Coordination Inactive</h2>
            <p>{error}</p>
            <button onClick={() => window.location.href = '/dashboard'} className="btn-primary">
              GO TO DASHBOARD
            </button>
         </div>
         <style>{`
            .request-page-error { height: 100vh; display: flex; align-items: center; justify-content: center; background: var(--offwhite); padding: 20px; }
            .error-card { text-align: center; padding: 40px; border-radius: 32px; max-width: 500px; }
            .error-card h2 { margin: 24px 0 12px; color: var(--ink); }
            .error-card p { color: var(--ink-soft); margin-bottom: 32px; }
         `}</style>
      </div>
    );
  }

  return (
    <div className="request-page-premium">
      <div className="mesh-bg">
        <div className="blob blob-1"></div>
        <div className="blob blob-2"></div>
      </div>

      {isAccepting && (
        <AcceptingProgress progress={acceptProgress} statusText={acceptStatus} />
      )}

      <div className=" coordination-container">
        <header className="request-header">
           <button className="back-btn" onClick={() => window.history.back()}>
              <ChevronLeft size={20} />
              <span>Back</span>
           </button>
           <div className="header-main">
              <div className={`status-pill ${request.status}`}>
                {request.status === 'awaiting-driver' ? 'Awaiting Driver' : 
                 request.status === 'awaiting-activation' ? 'Awaiting Activation' : 
                 request.status === 'cancelled' ? 'Cancelled' :
                 request.status === 'rejected' ? 'Request Declined' :
                 request.status === 'new-time-proposed' ? 'New Time Proposed' :
                 'Coordination Phase'}
              </div>
              <h1>Job Request Coordination</h1>
              <div className="reference-group">
                <p>Reference: #{request.id.slice(0, 8).toUpperCase()}</p>
                <button 
                  className="copy-ref-btn" 
                  onClick={() => {
                    navigator.clipboard.writeText(request.id);
                    alert("Reference ID copied to clipboard!");
                  }}
                  title="Copy Full Reference ID"
                >
                  <Copy size={14} />
                </button>
              </div>
              {request.status === 'awaiting-activation' && (
                <div className="tc-banner fade-in">
                  <div className="tc-icon"><Clock size={16} /></div>
                  <div className="tc-text">
                    <strong>Awaiting T&C:</strong> The system is still waiting for the customer to accept the Terms & Conditions.
                  </div>
                  {isAdmin && (
                    <button 
                      className="btn-accept-tc-inline"
                      onClick={handleAcceptTcOnBehalf}
                      disabled={isAcceptingTc}
                      title="Accept Terms & Conditions on behalf of customer"
                    >
                      <CheckCircle2 size={14} className={isAcceptingTc ? 'spin' : ''} />
                      <span>{isAcceptingTc ? 'ACCEPTING T&C...' : 'ACCEPT T&C ON BEHALF'}</span>
                    </button>
                  )}
                </div>
              )}
           </div>
           
           {(request.status === 'pending' || request.status === 'new-time-proposed' || request.status === 'awaiting-activation') && !isHistory && (
             <div className="operator-actions desktop-only">
               {isAdmin ? (
                 <>
                   <button className="btn-reject" onClick={handleCancelRequest}>
                     <XCircle size={18} /> CANCEL REQUEST
                   </button>
                   <button className="btn-reject" onClick={handleReject}>
                     <XCircle size={18} /> DECLINE JOB
                   </button>
                   {request.preferredTime && (
                     <button className="btn-propose" onClick={() => setIsTimeModalOpen(true)}>
                       <Clock size={18} /> PROPOSE NEW TIME
                     </button>
                   )}
                   {request.status === 'awaiting-activation' ? (
                     <button 
                       className="btn-accept shadow-teal" 
                       onClick={handleAcceptTcOnBehalf}
                       disabled={isAcceptingTc}
                       style={{ background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)' }}
                       title="Accept Terms & Conditions on behalf of customer"
                     >
                       <div className="accept-content">
                         <CheckCircle2 size={18} className={isAcceptingTc ? 'spin' : ''} />
                         <span>{isAcceptingTc ? 'ACCEPTING T&C...' : 'ACCEPT T&C ON BEHALF'}</span>
                       </div>
                     </button>
                   ) : (
                     <button 
                       className="btn-accept shadow-teal" 
                       onClick={handleAccept}
                     >
                       <div className="accept-content">
                         <CheckCircle2 size={18} /> 
                         <span>{request.status === 'new-time-proposed' ? 'ACCEPT NEW TIME' : 'ACCEPT JOB'}</span>
                       </div>
                       {request.preferredTime && (
                         <div className="btn-badge">Time Priority</div>
                       )}
                     </button>
                   )}
                 </>
               ) : isLpoUser ? (
                 <>
                   <button className="btn-reject" onClick={handleCancelRequest}>
                     <XCircle size={18} /> CANCEL REQUEST
                   </button>
                   {request.status === 'new-time-proposed' && (
                     <button className="btn-accept shadow-teal" onClick={handleAccept}>
                        <div className="accept-content">
                          <CheckCircle2 size={18} /> 
                          <span>ACCEPT NEW TIME</span>
                        </div>
                     </button>
                   )}
                 </>
               ) : (
                 <>
                   <button className="btn-reject" onClick={handleReject}>
                     <XCircle size={18} /> DECLINE JOB
                   </button>
                   {request.preferredTime && (
                     <button className="btn-propose" onClick={() => setIsTimeModalOpen(true)}>
                       <Clock size={18} /> PROPOSE NEW TIME
                     </button>
                   )}
                   <button 
                     className={`btn-accept ${request.status === 'awaiting-activation' ? 'disabled' : 'shadow-teal'}`} 
                     onClick={handleAccept}
                     title={request.status === 'awaiting-activation' ? "Awaiting Customer T&C Activation" : ""}
                   >
                     <div className="accept-content">
                       <CheckCircle2 size={18} /> 
                       <span>ACCEPT JOB</span>
                     </div>
                     {request.preferredTime && (
                       <div className="btn-badge">Time Priority</div>
                     )}
                   </button>
                 </>
               )}
             </div>
           )}
        </header>

        <div className="request-grid">
           {/* Left: Job Details */}
           <aside className="details-sidebar glass-card">
              <div className="detail-section">
                 <div className="section-title">
                    <Building2 size={18} />
                    <h3>Client Details</h3>
                 </div>
                 <div className="info-box">
                    <div className="info-row">
                       <UserIcon size={14} />
                       <strong>{request.customer.company}</strong>
                    </div>
                    <div className="info-row">
                       <UserIcon size={14} />
                       <span>{request.customer.firstName} {request.customer.lastName}</span>
                    </div>
                    <div className="info-row">
                       <Phone size={14} />
                       <span>{request.customer.phone}</span>
                    </div>
                    <div className="info-row">
                       <Mail size={14} />
                       <span>{request.customer.email}</span>
                    </div>
                 </div>
              </div>

              <div className="detail-section">
                 <div className="section-title">
                    <MapPin size={18} />
                    <h3>Location</h3>
                 </div>
                 <div className="location-card">
                    <p className="address">{request.customer.address}</p>
                    <p className="suburb">{request.customer.suburb}, {request.customer.state} {request.customer.postcode}</p>
                 </div>
              </div>

              <div className="detail-section">
                 <div className="section-title">
                    <Truck size={18} />
                    <h3>Service Logistics</h3>
                 </div>
                 <div className="logistics-grid">
                    <div className="log-item">
                       <label>Service</label>
                       <span>{request.service.replace(/-/g, ' ')}</span>
                    </div>
                    <div className="log-item">
                       <label>Billing</label>
                       <span>{request.billing}</span>
                    </div>
                    <div className="log-item">
                       <label>Date</label>
                       <span>{parseLocalDate(request.date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                    </div>
                    {request.jobType === 'scheduled' && request.frequency && (
                       <div className="log-item">
                          <label>Frequency</label>
                          <span style={{ textTransform: 'capitalize' }}>{request.frequency.join(', ')}</span>
                       </div>
                    )}
                 </div>
                 {request.preferredTime && (
                     <div className="time-highlight-banner">
                        <div className="time-icon-area">
                           <Clock size={20} className="pulse-clock" />
                        </div>
                        <div className="time-text-area">
                           <label>SERVICE {request.timeConstraintType === 'ON' ? 'ON' : 'AFTER'}</label>
                           <span className="time-value">{request.preferredTime}</span>
                        </div>
                     </div>
                  )}
              </div>

              {request.customer.instructions && (
                <div className="detail-section">
                  <div className="section-title">
                    <Clock size={18} />
                    <h3>Instructions</h3>
                  </div>
                  <div className="instructions-box">
                     {request.customer.instructions}
                  </div>
                </div>
              )}

              {/* Proof of Delivery (POD) Section */}
              <div className="detail-section">
                <div className="section-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Camera size={18} />
                    <h3>Proof of Delivery (POD)</h3>
                  </div>
                  {isAdmin && (
                    <button 
                      className="btn-pod-mini-action"
                      onClick={() => handleOpenPod('upload')}
                      title="Upload or manage Proof of Delivery"
                    >
                      <Upload size={12} />
                      <span>{request.podPhotos && request.podPhotos.length > 0 ? 'Manage' : 'Upload'}</span>
                    </button>
                  )}
                </div>

                {request.podPhotos && request.podPhotos.length > 0 ? (
                  <div className="pod-req-gallery">
                    <div className="pod-req-grid">
                      {request.podPhotos.map((photo: any, idx: number) => (
                        <div 
                          key={photo.id || idx}
                          className="pod-req-thumb"
                          onClick={() => handleOpenPod('view', idx)}
                          title="View high-resolution POD photo"
                        >
                          <img src={photo.url} alt={`POD ${idx + 1}`} />
                          <div className="pod-req-overlay">
                            <Eye size={14} />
                          </div>
                        </div>
                      ))}
                    </div>
                    <button className="btn-view-all-pod" onClick={() => handleOpenPod('view', 0)}>
                      <Eye size={14} />
                      <span>View Full POD ({request.podPhotos.length})</span>
                    </button>
                    {request.podNotes && (
                      <div className="pod-req-notes">
                        <span>Note: {request.podNotes}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="pod-req-empty">
                    <span>{isAdmin ? "No POD attached. Click 'Upload' to attach delivery photos." : "No Proof of Delivery photos uploaded yet."}</span>
                  </div>
                )}
              </div>

               {(isLpoUser || isAdmin) && franchisees.length > 1 && (
                <div className="detail-section">
                  <div className="section-title">
                    <Building2 size={18} />
                    <h3>Franchisee Context</h3>
                  </div>
                  <div className="franchisee-list">
                    {franchisees.map(f => (
                      <button 
                        key={f.id} 
                        className={`zee-switch-btn ${zeeParam === f.id ? 'active' : ''}`}
                        onClick={() => setSearchParams({ zee: f.id })}
                      >
                        {f.name}
                        {zeeParam === f.id && <CheckCircle2 size={14} />}
                      </button>
                    ))}
                  </div>
                  <div className="context-help">
                    <Info size={12} />
                    <span>Actions and notifications will be sent to the selected franchisee.</span>
                  </div>
                </div>
               )}

               {(isLpoUser || isAdmin) && (
                <div className="detail-section">
                   <button className="copy-link-btn" onClick={() => {
                      const url = `${window.location.origin}/request/${id}?zee=${zeeParam || ''}`;
                      navigator.clipboard.writeText(url);
                      alert("Coordination link copied to clipboard!");
                   }}>
                      Copy Link for {franchisees.find(f => f.id === zeeParam)?.name || 'Franchisee'}
                   </button>
                </div>
               )}
           </aside>

           {/* Right: Chat Coordination */}
           <main className="chat-interface glass-card">
              {isExternalUser && request.status === 'awaiting-driver' && !isHistory && (
                 <div className="guest-connection-banner fade-in">
                    <div className="banner-icon pulse">
                       <Zap size={18} />
                    </div>
                    <div className="banner-text">
                       <strong>Keep this page open!</strong>
                       <p>We'll notify you here with a sound when the LPO responds.</p>
                    </div>
                    {Notification.permission !== 'granted' && (
                       <button className="btn-enable-alerts" onClick={async () => {
                          const token = await requestNotificationPermission();
                          if (token && id) {
                             await saveTokenToFirestore(token, 'customer', id);
                             alert("Notifications enabled! You'll get popups even if you're in another tab.");
                          }
                       }}>
                          ENABLE ALERTS
                       </button>
                    )}
                 </div>
              )}

              {request.status === 'rejected' && (
                 <div className="rejection-banner-inline">
                    <div className="banner-top">
                       <XCircle size={20} color="#ff4757" />
                       <h4>Request Declined</h4>
                    </div>
                    <div className="banner-body">
                       <div className="banner-item">
                          <label>Reason</label>
                          <span>{request.rejectionReason || 'Other'}</span>
                       </div>
                       {request.rejectionNotes && (
                          <div className="banner-item">
                             <label>Notes</label>
                             <p>{request.rejectionNotes}</p>
                          </div>
                       )}
                    </div>
                    
                    {!isLpoUser && !isHistory && request.preferredTime && (
                       <div className="reprocess-mini">
                          <button className="btn-show-reprocess" onClick={() => {
                             // Toggle a local state or just scroll to a form
                             const el = document.getElementById('reprocess-form-anchor');
                             el?.scrollIntoView({ behavior: 'smooth' });
                          }}>
                             PROPOSE NEW TIME
                          </button>
                       </div>
                    )}
                 </div>
              )}

              <div className="chat-header">
                 <MessageSquare size={20} />
                 <h2>Coordination Chat</h2>
                 <span className="live-indicator">{isHistory ? 'ARCHIVED' : 'LIVE'}</span>
              </div>

              <div className="chat-messages">
                 {(!request.chat || request.chat.length === 0) ? (
                    <div className="empty-chat">
                       <MessageSquare size={48} />
                       <p>Start the coordination by sending a message.</p>
                       <span className="hint">Questions about timing, access, or billing can be discussed here.</span>
                    </div>
                 ) : (
                    request.chat
                      .filter((msg: any) => {
                        if (isLpoUser || isAdmin) return true;
                        if (msg.sender === 'system') return true;
                        // For franchisees, show messages that match their zee OR have no zee (global/legacy)
                        return !msg.zee || msg.zee === zeeParam;
                      })
                      .map((msg: any, idx: number) => {
                        if (msg.sender === 'system') {
                           return (
                              <div key={idx} className="system-message">
                                 <div className="system-message-content">
                                    <span className="system-icon"><Clock size={14} /></span>
                                    {msg.text}
                                 </div>
                                 <div className="message-time">
                                    {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                 </div>
                              </div>
                           );
                        }
                        
                        const senderName = msg.sender === 'operator' ? 'LPO' : 'Franchisee';
                        const zeeInfo = (isLpoUser || isAdmin) && msg.zee ? franchisees.find(f => f.id === msg.zee) : null;

                        return (
                           <div key={idx} className={`message-bubble ${msg.sender}`}>
                              <div className="sender-label">
                                 {senderName}
                                 {zeeInfo && <span className="zee-label-inline"> • {zeeInfo.name}</span>}
                              </div>
                              <div className="message-content">{msg.text}</div>
                              <div className="message-time">
                                 {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </div>
                           </div>
                        );
                      })
                 )}
                 <div ref={chatEndRef} />
              </div>

              {isHistory ? (
                <div className="history-notice">
                   <Clock size={16} />
                   <span>This job has moved to history. Chat is now read-only.</span>
                </div>
              ) : (
                <form className="chat-input-area" onSubmit={handleSendMessage}>
                   <input 
                     type="text" 
                     placeholder="Type your message here..."
                     value={message}
                     onChange={(e) => setMessage(e.target.value)}
                   />
                   <button type="submit" className="send-btn" disabled={!message.trim()}>
                      <Send size={18} />
                   </button>
                </form>
              )}

              {request.status === 'rejected' && !isLpoUser && !isHistory && (
                 <div id="reprocess-form-anchor" className="reprocess-section-inline">
                    <div className="reprocess-header">
                       <h3>Submit a new proposed time</h3>
                       <p>If you'd like the customer to review this again, pick a new date and time.</p>
                    </div>
                    <form className="reprocess-form" onSubmit={handleReprocess}>
                       <div className="form-row">
                          <div className="input-group">
                             <label>New Date</label>
                             <div className="custom-reprocess-date">
                                <CustomDatePicker 
                                   value={newDate}
                                   onChange={(val) => setNewDate(val)}
                                   min={formatDateForInput(new Date())}
                                />
                             </div>
                          </div>
                          <div className="input-group">
                             <label>Preferred Time</label>
                             <input 
                                type="time" 
                                value={newTime}
                                onChange={(e) => setNewTime(e.target.value)}
                             />
                          </div>
                       </div>
                       <button type="submit" className="btn-reprocess">
                          RESUBMIT REQUEST
                       </button>
                    </form>
                 </div>
              )}
           </main>
        </div>
      </div>

       {(request.status === 'pending' || request.status === 'new-time-proposed' || request.status === 'awaiting-activation') && !isHistory && (
        <div className="mobile-operator-actions mobile-only">
          <div className="actions-container">
            {isAdmin ? (
              <>
                <button className="btn-reject" onClick={handleCancelRequest}>
                  <XCircle size={18} /> CANCEL
                </button>
                <button className="btn-reject" onClick={handleReject}>
                  <XCircle size={18} /> DECLINE
                </button>
                {request.preferredTime && (
                  <button className="btn-propose-mobile" onClick={() => setIsTimeModalOpen(true)}>
                    <Clock size={18} /> PROPOSE TIME
                  </button>
                )}
                {request.status === 'awaiting-activation' ? (
                  <button 
                    className="btn-accept shadow-teal" 
                    onClick={handleAcceptTcOnBehalf}
                    disabled={isAcceptingTc}
                    style={{ background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)' }}
                  >
                    <CheckCircle2 size={18} className={isAcceptingTc ? 'spin' : ''} /> 
                    <span>{isAcceptingTc ? 'ACCEPTING...' : 'ACCEPT T&C'}</span>
                  </button>
                ) : (
                  <button 
                    className="btn-accept shadow-teal" 
                    onClick={handleAccept}
                  >
                    <CheckCircle2 size={18} /> 
                    <span>{request.status === 'new-time-proposed' ? 'ACCEPT TIME' : 'ACCEPT'}</span>
                  </button>
                )}
              </>
            ) : isLpoUser ? (
              <>
                <button className="btn-reject" style={{ width: '100%' }} onClick={handleCancelRequest}>
                  <XCircle size={18} /> CANCEL REQUEST
                </button>
                {request.status === 'new-time-proposed' && (
                  <button className="btn-accept shadow-teal" onClick={handleAccept}>
                    <CheckCircle2 size={18} /> ACCEPT NEW TIME
                  </button>
                )}
              </>
            ) : (
              <>
                <button className="btn-reject" onClick={handleReject}>
                  <XCircle size={18} /> DECLINE
                </button>
                {request.preferredTime && (
                  <button className="btn-propose-mobile" onClick={() => setIsTimeModalOpen(true)}>
                    <Clock size={18} /> PROPOSE TIME
                  </button>
                )}
                <button 
                  className={`btn-accept ${request.status === 'awaiting-activation' ? 'disabled' : 'shadow-teal'}`} 
                  onClick={handleAccept}
                >
                  <CheckCircle2 size={18} /> 
                  <span>ACCEPT</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {isRejectModalOpen && (
        <div className="modal-overlay">
           <div className="modal-content">
              <div className="modal-header">
                 <h3>Decline Job Request</h3>
                 <button className="close-btn" onClick={() => setIsRejectModalOpen(false)}>
                    <XCircle size={24} />
                 </button>
              </div>
              <div className="modal-body">
                 <div className="input-group">
                    <label>Reason for declining <span style={{color: '#ff4757'}}>*</span></label>
                    <select value={rejectReason} onChange={(e) => setRejectReason(e.target.value)}>
                       <option value="">-- Select a reason --</option>
                       <option value="No Capacity Today">No Capacity Today</option>
                       <option value="Outside Territory">Outside Territory</option>
                       <option value="Vehicle Breakdown">Vehicle Breakdown</option>
                       <option value="Service Not Offered">Service Not Offered</option>
                       {isExternalUser && <option value="Unsuitable Time">Unsuitable Time</option>}
                       {isExternalUser && <option value="Found Other Provider">Found Other Provider</option>}
                       <option value="Other">Other</option>
                    </select>
                 </div>
                 <div className="input-group">
                    <label>Additional Notes <span style={{color: '#ff4757'}}>*</span></label>
                    <textarea 
                       placeholder={isLpoUser ? "Please provide details for the Franchisee and dispatch team..." : "Please let us know why you are declining this request..."}
                       value={rejectNotes}
                       onChange={(e) => setRejectNotes(e.target.value)}
                    />
                 </div>
              </div>
              <div className="modal-actions">
                 <button className="btn-cancel" onClick={() => setIsRejectModalOpen(false)}>CANCEL</button>
                 <button className="btn-confirm-reject" onClick={submitReject}>CONFIRM DECLINE</button>
              </div>
           </div>
        </div>
      )}

      {isTimeModalOpen && (
        <div className="modal-overlay">
           <div className="modal-content">
              <div className="modal-header">
                 <h3>Propose New Time</h3>
                 <button className="close-btn" onClick={() => setIsTimeModalOpen(false)}>
                    <XCircle size={24} />
                 </button>
              </div>
              <div className="modal-body">
                 <p style={{ color: 'var(--ink-soft)', fontSize: '0.9rem', marginBottom: '10px' }}>
                   If you can't make the requested time, please suggest a new "Service at or after" time for the customer to review.
                 </p>
                 <div className="input-group">
                    <label>Proposed Completion Time</label>
                    <input 
                       type="time" 
                       value={proposedTime}
                       onChange={(e) => setProposedTime(e.target.value)}
                    />
                 </div>
              </div>
              <div className="modal-actions">
                 <button className="btn-cancel" onClick={() => setIsTimeModalOpen(false)}>CANCEL</button>
                 <button className="btn-confirm-time shadow-teal" onClick={handleProposeNewTime} disabled={!proposedTime}>
                   SUBMIT PROPOSAL
                 </button>
              </div>
           </div>
        </div>
      )}

      {isAcceptModalOpen && (
        <div className="modal-overlay">
           <div className="modal-content">
              <div className="modal-header">
                 <h3>Accept Job Request</h3>
                 <button className="close-btn" onClick={() => setIsAcceptModalOpen(false)}>
                    <XCircle size={24} />
                 </button>
              </div>
              <div className="modal-body">
                 <p style={{ color: 'var(--ink-soft)', fontSize: '0.9rem', marginBottom: '10px' }}>
                   Please provide a tentative time when the service will be performed on{' '}
                   <strong>
                     {request?.date ? parseLocalDate(request.date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' }) : 'today'}
                   </strong>
                   . This will be shared with the customer.
                 </p>
                 <div className="input-group">
                    <label>Tentative Service Time</label>
                    <input 
                       type="time" 
                       value={tentativeTime}
                       onChange={(e) => setTentativeTime(e.target.value)}
                    />
                 </div>
              </div>
              <div className="modal-actions">
                 <button className="btn-cancel" onClick={() => setIsAcceptModalOpen(false)}>CANCEL</button>
                 <button className="btn-confirm-time shadow-teal" onClick={() => confirmAccept()} disabled={!tentativeTime}>
                   CONFIRM ACCEPTANCE
                 </button>
              </div>
           </div>
        </div>
      )}

      <PodModal 
        isOpen={isPodModalOpen}
        onClose={() => setIsPodModalOpen(false)}
        job={request}
        isAdmin={isAdmin}
        mode={podModalMode}
        initialPhotoIndex={podInitialPhotoIndex}
        collectionName="requests"
        onSuccess={handlePodSuccess}
      />

      <style>{`
        .request-page-premium { min-height: 100vh; background: var(--offwhite); padding: 40px 24px; position: relative; overflow-x: hidden; }
        .mesh-bg { position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: 0; filter: blur(100px); opacity: 0.5; }
        .blob { position: absolute; border-radius: 50%; width: 600px; height: 600px; background: var(--cream-warm); }
        .blob-1 { top: -100px; right: -100px; }
        .blob-2 { bottom: -100px; left: -100px; background: var(--cream-warm); }

        .coordination-container { position: relative; z-index: 1; max-width: 1200px; margin: 0 auto; }

        .request-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 40px; }
        .back-btn { display: flex; align-items: center; gap: 8px; background: transparent; border: none; color: var(--ink-soft); font-weight: 700; cursor: pointer; }
        .header-main h1 { font-family: var(--font-headings); font-size: 2rem; font-weight: 400; color: var(--ink); margin: 8px 0 4px; letter-spacing: -0.025em; }
        .header-main p { font-weight: 500; color: var(--ink-soft); font-family: var(--font-ui); font-size: 0.75rem; letter-spacing: 0.05em; }
        .reference-group { display: flex; align-items: center; gap: 8px; }
        .reference-group p { margin: 0; }
        .copy-ref-btn { 
          background: rgba(0, 0, 0, 0.03); 
          border: none; 
          border-radius: 6px; 
          padding: 4px; 
          cursor: pointer; 
          display: flex; 
          align-items: center; 
          justify-content: center;
          color: var(--ink-soft);
          transition: all 0.2s;
        }
        .copy-ref-btn:hover { background: rgba(0, 0, 0, 0.08); color: var(--ink); }
        .status-pill { display: inline-block; padding: 4px 12px; borderRadius: 20px; font-family: var(--font-ui); font-size: 0.65rem; font-weight: 500; text-transform: uppercase; letter-spacing: 0.16em; }
        .status-pill.pending { background: var(--cream-warm); color: var(--gold); }
        .tc-banner { margin-top: 12px; display: inline-flex; align-items: center; gap: 12px; background: rgba(255, 193, 7, 0.1); border: 1px solid rgba(255, 193, 7, 0.3); padding: 10px 16px; border-radius: 12px; color: #b38600; font-family: var(--font-ui); font-size: 0.8rem; flex-wrap: wrap; }
        .tc-icon { display: flex; align-items: center; }
        .btn-accept-tc-inline {
          background: linear-gradient(135deg, #059669 0%, #10b981 100%);
          color: white;
          border: none;
          padding: 6px 14px;
          border-radius: 8px;
          font-weight: 700;
          font-size: 0.75rem;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          cursor: pointer;
          transition: all 0.2s ease;
          box-shadow: 0 2px 8px rgba(16, 185, 129, 0.3);
        }
        .btn-accept-tc-inline:hover {
          background: linear-gradient(135deg, #047857 0%, #059669 100%);
          box-shadow: 0 4px 12px rgba(16, 185, 129, 0.4);
        }
        .btn-accept-tc-inline:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }

        .operator-actions { display: flex; gap: 12px; }
        .btn-reject { background: white; color: #ff4757; border: 1px solid #ffdada; padding: 12px 24px; border-radius: 14px; font-weight: 800; display: flex; align-items: center; gap: 10px; cursor: pointer; }
        
        .request-grid { display: grid; grid-template-columns: 350px 1fr; gap: 32px; }

        .glass-card { background: rgba(255, 255, 255, 0.7); backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.4); border-radius: 32px; padding: 32px; }
        
        .section-title { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; color: var(--ink); }
        .section-title h3 { font-family: var(--font-ui); font-size: 0.7rem; font-weight: 500; margin: 0; text-transform: uppercase; letter-spacing: 0.16em; }

        .info-box { background: var(--paper); padding: 16px; border-radius: 16px; display: flex; flex-direction: column; gap: 10px; }
        .info-row { display: flex; align-items: center; gap: 10px; font-size: 0.9rem; color: var(--ink-soft); }
        .info-row strong { color: var(--ink); }

        .location-card { background: var(--paper); padding: 16px; border-radius: 16px; }
        .location-card .address { font-weight: 700; color: var(--ink); margin-bottom: 4px; }
        .location-card .suburb { font-size: 0.8rem; color: var(--ink-soft); font-weight: 600; }

        .logistics-grid { display: grid; gap: 12px; grid-template-columns: 1fr 1fr; margin-bottom: 20px; }
        .log-item { display: flex; flex-direction: column; gap: 4px; }
        .log-item label { font-family: var(--font-ui); font-size: 0.6rem; font-weight: 500; color: var(--ink-soft); text-transform: uppercase; letter-spacing: 0.16em; }
        .log-item span { font-weight: 700; color: var(--ink); font-size: 0.9rem; }

        .time-highlight-banner { 
           background: var(--cream-warm); 
           border: 1px solid var(--gold); 
           border-radius: 16px; 
           padding: 16px; 
           display: flex; 
           align-items: center; 
           gap: 16px; 
           margin-top: 4px;
           box-shadow: 0 4px 12px rgba(168, 118, 58, 0.1);
         }
         .time-icon-area { 
           width: 40px; 
           height: 40px; 
           background: var(--gold); 
           color: white; 
           border-radius: 12px; 
           display: flex; 
           align-items: center; 
           justify-content: center; 
         }
         .pulse-clock { animation: clockPulse 2s infinite; }
         @keyframes clockPulse { 0% { transform: scale(1); } 50% { transform: scale(1.1); } 100% { transform: scale(1); } }
         
         .time-text-area { display: flex; flex-direction: column; gap: 2px; }
         .time-text-area label { font-family: var(--font-ui); font-size: 0.6rem; font-weight: 900; color: var(--gold); letter-spacing: 0.5px; }
         .time-value { font-size: 1.3rem; font-weight: 900; color: var(--ink); letter-spacing: -0.5px; }

         .btn-accept.disabled { opacity: 0.5; cursor: not-allowed; filter: grayscale(1); }
         .btn-accept { position: relative; overflow: visible; display: flex; flex-direction: column; align-items: center; padding: 12px 24px; min-width: 160px; background: var(--ink); color: white; border: none; border-radius: 14px; font-weight: 800; cursor: pointer; transition: all 0.2s; }
         .accept-content { display: flex; align-items: center; gap: 8px; }
          .btn-badge { 
            position: absolute; 
            top: -10px; 
            right: -10px; 
            background: var(--gold); 
            color: white; 
            font-family: var(--font-ui);
            font-size: 0.55rem; 
            font-weight: 500; 
            padding: 4px 10px; 
            border-radius: 20px; 
            box-shadow: 0 4px 10px rgba(168, 118, 58, 0.3);
            text-transform: uppercase;
            letter-spacing: 0.16em;
            border: 2px solid var(--offwhite);
          }

         .btn-propose { background: var(--cream-warm); color: var(--gold); border: 1px solid var(--gold); padding: 12px 20px; border-radius: 14px; font-weight: 800; display: flex; align-items: center; gap: 8px; cursor: pointer; }
         .btn-propose-mobile { background: var(--cream-warm); color: var(--gold); border: 1px solid var(--gold); padding: 12px 10px; border-radius: 14px; font-weight: 800; display: flex; align-items: center; justify-content: center; gap: 6px; }
         .btn-confirm-time { background: var(--ink); color: white; border: none; }
         .btn-confirm-time:disabled { opacity: 0.5; }
         
         .status-pill.new-time-proposed { background: #e3f2fd; color: #1976d2; }

         .instructions-box { background: var(--cream-warm); padding: 16px; border-radius: 16px; font-size: 0.85rem; color: var(--ink-soft); font-weight: 600; line-height: 1.5; border-left: 4px solid var(--gold); }

        .chat-interface { flex: 1; display: flex; flex-direction: column; min-height: 500px; padding: 0 !important; overflow: hidden; }
        .chat-header { display: flex; align-items: center; gap: 12px; margin: 32px 32px 24px; }
        .live-indicator { font-family: var(--font-ui); background: var(--cream-warm); color: var(--gold); font-size: 0.55rem; font-weight: 500; padding: 2px 8px; border-radius: 50px; letter-spacing: 0.16em; }

        .chat-messages { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 16px; margin-bottom: 24px; padding-right: 15px; }
        .message-bubble { max-width: 80%; padding: 16px; border-radius: 20px; position: relative; }
        .message-bubble.user { align-self: flex-start; background: var(--paper); color: var(--ink-soft); border-bottom-left-radius: 4px; }
        .message-bubble.operator { align-self: flex-end; background: var(--ink); color: white; border-bottom-right-radius: 4px; }

        .sender-label { font-size: 0.65rem; font-weight: 800; opacity: 0.7; margin-bottom: 4px; text-transform: uppercase; }
        .message-content { font-weight: 600; font-size: 0.95rem; line-height: 1.4; }
        .message-time { font-size: 0.6rem; opacity: 0.5; margin-top: 6px; text-align: right; }

        .chat-input-area { display: flex; gap: 12px; background: var(--paper); padding: 8px; border-radius: 20px; border: 1px solid var(--cream-warm); }
        .chat-input-area input { flex: 1; border: none; padding: 12px 16px; font-weight: 500; font-size: 0.95rem; background: transparent; color: var(--ink); }
        .chat-input-area input:focus { outline: none; }
        .send-btn { background: var(--ink); color: white; border: none; width: 44px; height: 44px; border-radius: 14px; display: flex; align-items: center; justify-content: center; cursor: pointer; transition: all 0.2s; }
        .send-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .send-btn:hover { transform: scale(1.05); }

         .empty-chat { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--ink-soft); gap: 12px; }
         .empty-chat p { font-weight: 600; margin: 0; color: var(--ink); }
         .empty-chat .hint { font-size: 0.8rem; }
         
         .system-message { display: flex; flex-direction: column; align-items: center; margin: 16px 0; }
         .system-message-content { background: var(--cream-warm); color: var(--ink-soft); font-size: 0.8rem; padding: 6px 12px; border-radius: 12px; display: flex; align-items: center; gap: 6px; font-weight: 500; }

        .request-page-loading { height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--ink-soft); opacity: 0.6; }

        .mobile-only { display: none; }
        .desktop-only { display: flex; }

        /* Rejection View Styles */
        .rejection-view { padding: 20px; display: flex; flex-direction: column; gap: 24px; height: 100%; overflow-y: auto; }
        .rejection-header { text-align: center; margin-bottom: 10px; }
        .rejection-header h2 { color: var(--ink); margin: 16px 0 8px; font-size: 1.5rem; }
        .rejection-header p { color: var(--ink-soft); font-weight: 500; font-size: 0.9rem; }
        .rejection-details { display: flex; flex-direction: column; gap: 16px; background: var(--cream-warm); padding: 20px; border-radius: 20px; }
        .rejection-item label { font-size: 0.7rem; font-weight: 800; text-transform: uppercase; color: var(--ink-soft); letter-spacing: 0.1em; display: block; margin-bottom: 8px; }
        .reason-pill { display: inline-block; background: #ff4757; color: white; padding: 6px 16px; border-radius: 20px; font-weight: 700; font-size: 0.85rem; }
        .notes-box { background: white; padding: 16px; border-radius: 12px; color: var(--ink); font-weight: 500; font-size: 0.95rem; border: 1px solid rgba(0,0,0,0.05); }
        .reprocess-section { margin-top: 10px; padding-top: 24px; border-top: 1px dashed rgba(0,0,0,0.1); }
        .reprocess-section h3 { color: var(--ink); font-size: 1.1rem; margin-bottom: 6px; }
        .reprocess-section p { color: var(--ink-soft); font-size: 0.85rem; font-weight: 500; margin-bottom: 16px; }
        .reprocess-form { display: flex; flex-direction: column; gap: 16px; }
        .form-row { display: flex; gap: 16px; }
        .input-group { flex: 1; display: flex; flex-direction: column; gap: 8px; }
        .input-group label { font-size: 0.75rem; font-weight: 700; color: var(--ink); text-transform: uppercase; }
        .input-group input, .input-group select, .input-group textarea { padding: 12px; border: 1px solid rgba(0,0,0,0.1); border-radius: 12px; background: white; font-family: var(--font-ui); font-size: 0.9rem; }
        .btn-reprocess { background: var(--gold); color: white; border: none; padding: 14px; border-radius: 14px; font-weight: 800; font-size: 0.9rem; cursor: pointer; display: flex; justify-content: center; transition: all 0.2s; }
        .btn-reprocess:hover { transform: translateY(-2px); box-shadow: 0 4px 12px rgba(168, 118, 58, 0.3); }

        /* Modal Styles */
        .modal-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); backdrop-filter: blur(4px); z-index: 9999; display: flex; align-items: center; justify-content: center; padding: 20px; }
        .modal-content { background: white; width: 100%; max-width: 500px; border-radius: 24px; padding: 32px; box-shadow: 0 20px 40px rgba(0,0,0,0.2); }
        .modal-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
        .modal-header h3 { font-family: var(--font-headings); font-size: 1.5rem; color: var(--ink); margin: 0; }
        .close-btn { background: transparent; border: none; cursor: pointer; color: var(--ink-soft); padding: 4px; display: flex; }
        .modal-body { display: flex; flex-direction: column; gap: 20px; margin-bottom: 32px; }
        .modal-body select, .modal-body textarea { width: 100%; padding: 14px; border: 1px solid rgba(0,0,0,0.1); border-radius: 12px; font-family: var(--font-ui); font-size: 0.95rem; background: var(--offwhite); }
        .modal-body select:focus, .modal-body textarea:focus { outline: none; border-color: var(--ink); }
        .modal-body textarea { min-height: 100px; resize: vertical; }
        .modal-actions { display: flex; gap: 12px; }
        .modal-actions button { flex: 1; padding: 14px; border-radius: 14px; font-weight: 800; font-size: 0.9rem; cursor: pointer; transition: all 0.2s; }
        .btn-cancel { background: transparent; border: 1px solid rgba(0,0,0,0.1); color: var(--ink); }
        .btn-confirm-reject { background: #ff4757; border: none; color: white; }
        .btn-confirm-reject:hover { background: #ff2a3f; }

        @media (max-width: 900px) {
           .request-page-premium { padding: 24px 16px 120px; }
           .request-grid { grid-template-columns: 1fr; }
           .details-sidebar { order: 2; }
           .chat-interface { order: 1; min-height: 600px; margin-bottom: 32px; }
           .request-header { flex-direction: column; align-items: flex-start; gap: 20px; margin-bottom: 32px; }
           .header-main h1 { font-size: 1.5rem; }
           
           .desktop-only { display: none !important; }
           .mobile-only { display: block; }

           .mobile-operator-actions { 
             position: fixed; 
             bottom: 0; 
             left: 0; 
             right: 0; 
             background: rgba(255, 255, 255, 0.9); 
             backdrop-filter: blur(10px); 
             padding: 20px; 
             border-top: 1px solid rgba(26, 61, 51, 0.1); 
             z-index: 1000; 
             box-shadow: 0 -10px 30px rgba(0, 0, 0, 0.05);
           }
           .actions-container { 
             max-width: 600px; 
             margin: 0 auto; 
             display: flex; 
             gap: 12px; 
           }
           .actions-container button { flex: 1; min-width: 0; }
           .btn-accept { padding: 12px 16px; }
           .btn-reject { padding: 12px 16px; justify-content: center; }
        }

        /* New Inline Styles */
        .guest-connection-banner { background: var(--ink); color: white; margin: 20px; padding: 16px 20px; border-radius: 20px; display: flex; align-items: center; gap: 16px; box-shadow: 0 8px 24px rgba(26,61,51,0.15); border: 1px solid rgba(255,255,255,0.1); }
        .banner-icon { width: 36px; height: 36px; background: rgba(255,255,255,0.1); border-radius: 12px; display: flex; align-items: center; justify-content: center; color: var(--gold); flex-shrink: 0; }
        .banner-text { flex: 1; }
        .banner-text strong { display: block; font-size: 0.95rem; margin-bottom: 2px; }
        .banner-text p { margin: 0; font-size: 0.75rem; opacity: 0.7; font-weight: 500; }
        .btn-enable-alerts { background: var(--gold); color: var(--ink); border: none; padding: 10px 16px; border-radius: 12px; font-size: 0.75rem; font-weight: 800; cursor: pointer; transition: all 0.2s; white-space: nowrap; }
        .btn-enable-alerts:hover { transform: translateY(-2px); box-shadow: 0 4px 12px rgba(234,240,68,0.3); }
        
        .pulse { animation: pulse-shadow 2s infinite; }
        @keyframes pulse-shadow {
           0% { box-shadow: 0 0 0 0 rgba(234,240,68, 0.4); }
           70% { box-shadow: 0 0 0 10px rgba(234,240,68, 0); }
           100% { box-shadow: 0 0 0 0 rgba(234,240,68, 0); }
        }

        .rejection-banner-inline { background: #fff5f5; border: 1px solid #ffe3e3; border-radius: 20px; padding: 20px; margin: 20px; display: flex; flex-direction: column; gap: 12px; }
        .banner-top { display: flex; align-items: center; gap: 8px; }
        .banner-top h4 { margin: 0; color: #ff4757; font-size: 1rem; }
        .banner-body { display: grid; grid-template-columns: 1fr 2fr; gap: 16px; }
        .banner-item label { display: block; font-size: 0.65rem; font-weight: 800; text-transform: uppercase; color: var(--ink-soft); margin-bottom: 4px; }
        .banner-item span { font-weight: 700; color: var(--ink); }
        .banner-item p { margin: 0; font-size: 0.85rem; color: var(--ink-soft); font-weight: 500; }
        .reprocess-mini { margin-top: 4px; }
        .btn-show-reprocess { background: var(--ink); color: white; border: none; padding: 8px 16px; border-radius: 10px; font-size: 0.75rem; font-weight: 700; cursor: pointer; }
        .reprocess-section-inline { padding: 32px; border-top: 1px dashed rgba(0,0,0,0.1); background: var(--offwhite); }
        .reprocess-header h3 { margin: 0 0 4px; font-size: 1.1rem; }
        .reprocess-header p { margin: 0 0 20px; font-size: 0.85rem; color: var(--ink-soft); font-weight: 500; }
        .history-notice { display: flex; align-items: center; justify-content: center; gap: 10px; background: var(--cream-warm); color: var(--gold); padding: 16px; border-radius: 20px; margin: 0 20px 20px; font-size: 0.85rem; font-weight: 600; }
        
        /* Multi-Franchisee Context Styles */
        .zee-switch-btn { 
          display: flex; 
          align-items: center; 
          justify-content: space-between;
          width: 100%;
          padding: 12px 16px;
          background: var(--paper);
          border: 1px solid var(--cream-warm);
          border-radius: 12px;
          margin-bottom: 8px;
          cursor: pointer;
          transition: all 0.2s;
          font-weight: 700;
          color: var(--ink-soft);
          font-size: 0.85rem;
          text-align: left;
        }
        .zee-switch-btn:hover { background: var(--cream-warm); transform: translateX(4px); }
        .zee-switch-btn.active { background: var(--ink); color: white; border-color: var(--ink); }
        .context-help { display: flex; align-items: center; gap: 6px; margin-top: 8px; font-size: 0.7rem; color: var(--ink-soft); opacity: 0.7; font-weight: 500; line-height: 1.3; }
        .copy-link-btn { width: 100%; padding: 14px; background: var(--cream-warm); border: 1px dashed var(--gold); color: var(--gold); border-radius: 14px; font-weight: 800; font-size: 0.8rem; cursor: pointer; transition: all 0.2s; }
        .copy-link-btn:hover { background: var(--paper); border-style: solid; }
        .zee-label-inline { color: var(--gold); font-weight: 900; }

        /* POD Styles for RequestPage */
        .btn-pod-mini-action {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px 10px;
          border-radius: 8px;
          font-size: 0.72rem;
          font-weight: 700;
          background: #095c7b;
          color: white;
          border: none;
          cursor: pointer;
          transition: all 0.2s;
        }
        .btn-pod-mini-action:hover { background: #0d7ba5; transform: translateY(-1px); }

        .pod-req-gallery {
          display: flex;
          flex-direction: column;
          gap: 10px;
          margin-top: 8px;
        }

        .pod-req-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 8px;
        }

        .pod-req-thumb {
          position: relative;
          height: 70px;
          border-radius: 8px;
          overflow: hidden;
          cursor: pointer;
          border: 1px solid rgba(0, 0, 0, 0.08);
          transition: all 0.2s;
        }

        .pod-req-thumb img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }

        .pod-req-thumb:hover {
          transform: scale(1.05);
          border-color: #095c7b;
          box-shadow: 0 4px 12px rgba(9, 92, 123, 0.2);
        }

        .pod-req-overlay {
          position: absolute;
          inset: 0;
          background: rgba(9, 92, 123, 0.6);
          color: white;
          display: flex;
          align-items: center;
          justify-content: center;
          opacity: 0;
          transition: opacity 0.2s;
        }

        .pod-req-thumb:hover .pod-req-overlay {
          opacity: 1;
        }

        .btn-view-all-pod {
          width: 100%;
          padding: 8px 12px;
          border-radius: 8px;
          font-size: 0.75rem;
          font-weight: 700;
          background: rgba(9, 92, 123, 0.08);
          color: #095c7b;
          border: 1px solid rgba(9, 92, 123, 0.2);
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          cursor: pointer;
          transition: all 0.2s;
        }

        .btn-view-all-pod:hover {
          background: #095c7b;
          color: white;
        }

        .pod-req-notes {
          font-size: 0.75rem;
          color: var(--ink-soft);
          font-style: italic;
          background: var(--paper);
          padding: 6px 10px;
          border-radius: 6px;
          border: 1px solid rgba(0,0,0,0.05);
        }

        .pod-req-empty {
          padding: 12px;
          background: var(--paper);
          border-radius: 8px;
          border: 1px dashed rgba(0,0,0,0.1);
          font-size: 0.78rem;
          color: var(--ink-soft);
          opacity: 0.8;
          text-align: center;
        }
      `}</style>
    </div>
  );
};

export default RequestPage;
