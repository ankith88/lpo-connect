import React, { useState, useEffect, useRef } from 'react';
import { 
  ChevronRight,
  ChevronLeft, 
  Truck, 
  Repeat, 
  CheckCircle2,
  Info,
  Building2,
  User,
  Phone,
  MapPin,
  ClipboardList,
  CreditCard,
  Rocket,
  Lock,
  Clock,
  Mail,
  Database,
  Sparkles
} from 'lucide-react';
import { useJsApiLoader } from '@react-google-maps/api';
import { formatDateForInput, getDefaultBookingDate } from '../../utils/scheduling';
import CustomDatePicker from '../../components/CustomDatePicker';
import CustomTimePicker from '../../components/CustomTimePicker';
import CustomSelect from '../../components/CustomSelect';
import { useLpo } from '../../context/LpoContext';
import { collection, query, where, getDocs, addDoc, doc, updateDoc, serverTimestamp, arrayUnion } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, googleMapsApiKey, functions } from '../../firebase/config';

type ServiceType = 'site-to-lpo' | 'lpo-to-site' | 'round-trip';
type BillingOption = 'customer' | 'lpo';

interface JobData {
  customer: {
    company: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    address: string;
    address2?: string;
    suburb: string;
    state: string;
    postcode: string;
    instructions: string;
    netsuiteId?: string;
    coordinates?: { lat: number, lng: number };
    franchisee?: string;
    franchiseeText?: string;
  };
  service: ServiceType;
  serviceInternalId?: string;
  serviceRate?: string;
  billing: BillingOption;
  date: string;
  jobType: 'one-off' | 'scheduled';
  frequency: string[];
  preferredTime?: string;
  timeConstraintType?: 'ON' | 'AFTER';
  additionalBagRate?: string;
}

const LIBRARIES: ("places")[] = ["places"];

const NewJobForm: React.FC = () => {
  const { lpo: contextLpo, isAdmin, allLpos } = useLpo();
  const [selectedLpoId, setSelectedLpoId] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('lpoId') || contextLpo?.id || '';
  });

  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [animating, setAnimating] = useState(false);
  const [netsuiteMessage, setNetsuiteMessage] = useState<string | null>(null);
  const [customerStatus, setCustomerStatus] = useState<string | null>(null);
  const [isAwaitingTC, setIsAwaitingTC] = useState(false);
  const [isExistingCustomer, setIsExistingCustomer] = useState(false);
  const [createdRequestId, setCreatedRequestId] = useState<string | null>(null);
  const [isManualReview, setIsManualReview] = useState(false);
  
  // Processing States
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingProgress, setProcessingProgress] = useState(0);
  const [processingMessage, setProcessingMessage] = useState('');

  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  
  const { isLoaded } = useJsApiLoader({
    id: 'google-map-script',
    googleMapsApiKey: googleMapsApiKey,
    libraries: LIBRARIES
  });

  const [formData, setFormData] = useState<JobData>({
    customer: {
      company: '',
      firstName: '',
      lastName: '',
      email: '',
      phone: '',
      address: '',
      address2: '',
      suburb: '',
      state: '',
      postcode: '',
      instructions: '',
      franchisee: '',
      franchiseeText: '',
    },
    service: 'site-to-lpo',
    billing: 'lpo',
    date: formatDateForInput(getDefaultBookingDate()),
    jobType: 'one-off',
    frequency: [],
    preferredTime: '',
    timeConstraintType: 'AFTER',
    additionalBagRate: '',
  });

  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [addressPredictions, setAddressPredictions] = useState<google.maps.places.AutocompletePrediction[]>([]);
  const [, setIsSearchingAddress] = useState(false);
  const [allCustomers, setAllCustomers] = useState<any[]>([]);
  const [availableServices, setAvailableServices] = useState<{id: ServiceType, internalId: string, rate: string}[]>([]);

  const autocompleteServiceRef = useRef<google.maps.places.AutocompleteService | null>(null);
  const placesServiceRef = useRef<google.maps.places.PlacesService | null>(null);

  // Sync default selected LPO ID when context or allLpos loads
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paramLpoId = params.get('lpoId');
    if (paramLpoId) {
      if (selectedLpoId !== paramLpoId) {
        setSelectedLpoId(paramLpoId);
      }
      return;
    }
    if (!isAdmin && contextLpo?.id) {
      if (selectedLpoId !== contextLpo.id) {
        setSelectedLpoId(contextLpo.id);
      }
      return;
    }
    if (!selectedLpoId) {
      if (contextLpo?.id) {
        setSelectedLpoId(contextLpo.id);
      } else if (allLpos.length > 0) {
        setSelectedLpoId(allLpos[0].id);
      }
    }
  }, [contextLpo, allLpos, selectedLpoId, isAdmin]);

  // Compute active target LPO based on selectedLpoId
  const lpo = allLpos.find(l => l.id === selectedLpoId) || 
              (contextLpo?.id === selectedLpoId ? contextLpo : null) || 
              contextLpo || 
              (allLpos.length > 0 ? allLpos[0] : null);

  useEffect(() => {
    const draft = localStorage.getItem('rebook_draft');
    const editDraft = localStorage.getItem('edit_request_draft');
    
    if (draft && window.location.search.includes('rebook=true')) {
      try {
        const jobData = JSON.parse(draft);
        setFormData(prev => ({
          ...prev,
          customer: jobData.customer,
          service: jobData.service,
          billing: jobData.billing,
        }));
        localStorage.removeItem('rebook_draft');
      } catch (e) {
        console.error("Failed to parse rebook draft", e);
      }
    } else if (editDraft && window.location.search.includes('edit=true')) {
      try {
        const jobData = JSON.parse(editDraft);
        const customer = jobData.customer || {};
        if (customer.contact && !customer.firstName) {
          const parts = customer.contact.split(' ');
          customer.firstName = parts[0] || '';
          customer.lastName = parts.slice(1).join(' ') || '';
        }
        setFormData({
          customer: {
            ...customer,
            netsuiteId: jobData.customer?.netsuiteId || undefined
          },
          service: jobData.service,
          billing: jobData.billing,
          date: jobData.date,
          jobType: jobData.jobType,
          frequency: jobData.frequency || [],
          preferredTime: jobData.preferredTime || '',
          timeConstraintType: jobData.timeConstraintType || 'AFTER'
        });
        setIsExistingCustomer(true);
      } catch (e) {
        console.error("Failed to parse edit draft", e);
      }
    }
  }, [lpo]);

  const selectCustomer = (c: any) => {
    // Automatically switch active LPO to the customer's linked LPO
    if (c.lpo_id || c.lpoId) {
      setSelectedLpoId(c.lpo_id || c.lpoId);
    }

    const displayName = c.companyName || c.company_name || '';
    const parts = displayName.split(' ');
    
    // Extract service metadata
    const services: {id: ServiceType, internalId: string, rate: string}[] = [];
    
    if (c.lpoServiceAMPOInternalID && c.lpoServiceAMPOInternalID !== 'null') {
      services.push({ id: 'lpo-to-site', internalId: c.lpoServiceAMPOInternalID, rate: c.lpoServiceAMPORate || '10.00' });
    }
    
    if (c.lpoServicePMPOInternalID && c.lpoServicePMPOInternalID !== 'null') {
      services.push({ id: 'site-to-lpo', internalId: c.lpoServicePMPOInternalID, rate: c.lpoServicePMPORate || '10.00' });
    }
    
    if (c.lpoServiceAMPOPMPOInternalID && c.lpoServiceAMPOPMPOInternalID !== 'null') {
      services.push({ id: 'round-trip', internalId: c.lpoServiceAMPOPMPOInternalID, rate: c.lpoServiceAMPOPMPORate || '20.00' });
    }

    setAvailableServices(services);
    
    // Determine default service
    let defaultService = formData.service;
    let defaultId = '';
    let defaultRate = '';
    
    if (services.length > 0) {
      const match = services.find(s => s.id === formData.service);
      if (match) {
        defaultId = match.internalId;
        defaultRate = match.rate;
      } else {
        defaultService = services[0].id;
        defaultId = services[0].internalId;
        defaultRate = services[0].rate;
      }
    }

    setFormData({
      ...formData,
      customer: {
        company: displayName,
        firstName: c.first_name || parts[0] || '',
        lastName: c.last_name || (parts.length > 1 ? parts.slice(1).join(' ') : ''),
        email: c.customerEmail || c.email || '',
        phone: c.customerPhone || c.phone || '',
        address: c.address1 || c.address?.street || '',
        address2: c.address2 || c.address?.addr2 || c.address?.address2 || '',
        suburb: c.city || c.address?.suburb || '',
        state: c.state || c.address?.state || '',
        postcode: c.zip || c.address?.postcode || '',
        instructions: c.instructions || '',
        netsuiteId: c.companyId || c.customerInternalId || undefined,
        coordinates: c.coordinates || undefined,
        franchisee: c.franchisee || '',
        franchiseeText: c.franchiseeText || ''
      },
      service: defaultService,
      serviceInternalId: defaultId,
      serviceRate: defaultRate
    });
    setIsExistingCustomer(true);
    const rawJobType = (c.jobtype || c.jobType || '').toLowerCase();
    setFormData(prev => ({
      ...prev,
      billing: (c.billing || prev.billing) as BillingOption,
      jobType:
        rawJobType === 'scheduled'
          ? 'scheduled'
          : rawJobType === 'one-off' || rawJobType === 'adhoc'
            ? 'one-off'
            : prev.jobType
    }));
    setCustomerStatus(c.status || "Active");
    setSearchResults([]);
  };

  // Handle available services for new customers (Allow all, inheriting parent LPO rates/IDs if available)
  useEffect(() => {
    if (!isExistingCustomer) {
      const pmpoRate = parseFloat(lpo?.lpoServicePMPORate || '0') > 0 ? lpo!.lpoServicePMPORate! : '10.00';
      const ampoRate = parseFloat(lpo?.lpoServiceAMPORate || '0') > 0 ? lpo!.lpoServiceAMPORate! : '10.00';
      const pkgRate = parseFloat(lpo?.lpoServiceAMPOPMPORate || '0') > 0 ? lpo!.lpoServiceAMPOPMPORate! : '20.00';
      const services: {id: ServiceType, internalId: string, rate: string}[] = [
        { id: 'site-to-lpo', internalId: lpo?.lpoServicePMPOInternalID || '', rate: pmpoRate },
        { id: 'lpo-to-site', internalId: lpo?.lpoServiceAMPOInternalID || '', rate: ampoRate },
        { id: 'round-trip', internalId: lpo?.lpoServiceAMPOPMPOInternalID || '', rate: pkgRate }
      ];
      setAvailableServices(services);
    }
  }, [isExistingCustomer, lpo]);

  // Fetch customers (Across all LPOs for Admins, or active LPO for operators)
  useEffect(() => {
    const fetchAll = async () => {
      try {
        if (isAdmin && allLpos.length > 0) {
          const promises = allLpos.map(async (targetLpo) => {
            try {
              const q = query(collection(db, `lpo/${targetLpo.id}/customers`));
              const snapshot = await getDocs(q);
              return snapshot.docs.map(doc => ({ 
                ...doc.data(), 
                id: doc.id,
                lpo_id: targetLpo.id,
                lpoName: targetLpo.name || targetLpo.location || targetLpo.id
              }));
            } catch (err) {
              console.error(`Error fetching customers for LPO ${targetLpo.id}:`, err);
              return [];
            }
          });
          const results = await Promise.all(promises);
          const customers = results.flat();
          setAllCustomers(customers);

          // Handle pre-fill from URL params (e.g. from Customer Hub)
          const params = new URLSearchParams(window.location.search);
          const customerId = params.get('customerId');
          if (customerId) {
            const customer = customers.find(c => c.id === customerId);
            if (customer) {
              selectCustomer(customer);
            }
          }
        } else if (lpo) {
          const q = query(collection(db, `lpo/${lpo.id}/customers`));
          const snapshot = await getDocs(q);
          const customers = snapshot.docs.map(doc => ({ 
            ...doc.data(), 
            id: doc.id,
            lpo_id: lpo.id,
            lpoName: lpo.name || lpo.location || lpo.id
          }));
          setAllCustomers(customers);

          // Handle pre-fill from URL params (e.g. from Customer Hub)
          const params = new URLSearchParams(window.location.search);
          const customerId = params.get('customerId');
          if (customerId) {
            const customer = customers.find(c => c.id === customerId);
            if (customer) {
              selectCustomer(customer);
            }
          }
        }
      } catch (error) {
        console.error("Error fetching customers for cache:", error);
      }
    };
    fetchAll();
  }, [lpo?.id, isAdmin, allLpos]);

  useEffect(() => {
    const term = formData.customer.company.toLowerCase();
    if (term.length > 2) {
      const results = allCustomers.filter(c => {
        const name = (c.companyName || c.company_name || '').toLowerCase();
        const city = (c.city || c.address?.suburb || '').toLowerCase();
        const zip = (c.zip || c.address?.postcode || '').toLowerCase();
        return name.includes(term) || city.includes(term) || zip.includes(term);
      });
      setSearchResults(results);
    } else {
      setSearchResults([]);
    }
  }, [formData.customer.company, allCustomers]);



  const handleNext = () => {
    if (step === 1) {
      setValidationError(null);
      
      if (!formData.customer.address || !formData.customer.suburb) {
        setValidationError("Please select a valid address from the dropdown.");
        return;
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!formData.customer.email || !emailRegex.test(formData.customer.email)) {
        setValidationError("Please enter a valid email address.");
        return;
      }

      const phoneRegex = /^(\+?61|0)4\d{8}$|^(\+?61|0)[2378]\d{8}$/;
      const cleanPhone = formData.customer.phone.replace(/\s/g, '');
      if (!cleanPhone || !phoneRegex.test(cleanPhone)) {
        setValidationError("Please enter a valid contact phone number (AU Mobile or Landline).");
        return;
      }

      // T&C Compliance Check
      if (isExistingCustomer && customerStatus !== "Active") {
        setValidationError(`This customer (${formData.customer.company}) is still Awaiting T&C acceptance. You cannot proceed until their status is changed to Active.`);
        return;
      }

      if (!lpo?.franchiseeTerritoryJSON) {
        changeStep(step + 1);
        return;
      }

      let rawTerritories: any[] = [];
      if (Array.isArray(lpo.franchiseeTerritoryJSON)) {
        rawTerritories = lpo.franchiseeTerritoryJSON;
      } else {
        try {
          const parsed = JSON.parse(lpo.franchiseeTerritoryJSON);
          rawTerritories = Array.isArray(parsed) ? parsed : [];
        } catch (e) {
          console.error("Failed to parse territory:", e);
        }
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

      const userSuburb = formData.customer.suburb.trim().toUpperCase();
      const userState = formData.customer.state.trim().toUpperCase();
      const userPostcode = formData.customer.postcode.trim();

      const isValid = parsedTerritories.some(t => {
        return t.suburb.toUpperCase() === userSuburb && 
               t.state.toUpperCase() === userState && 
               t.postcode === userPostcode;
      });

      if (!isValid && userSuburb !== "" && !isManualReview) {
        setValidationError(`Sorry, the address in ${userSuburb} is outside our coverage.`);
        return;
      }
    }

    if (step === 2) {
      setValidationError(null);
      
      if (formData.jobType === 'scheduled' && formData.frequency.length === 0) {
        setValidationError("Please select at least one day for the recurring service.");
        return;
      }

      const now = new Date();
      const todayStr = formatDateForInput(now);
      
      if (formData.date === todayStr && now.getHours() >= 12) {
        setValidationError("Same-day booking is no longer available (it's past 12:00 PM). Please select the next available business day.");
        return;
      }
    }
    
    changeStep(step + 1);
  };

  const changeStep = (newStep: number) => {
    setAnimating(true);
    setTimeout(() => {
      setStep(newStep);
      setAnimating(false);
    }, 300);
  };

  const handleBack = () => {
    setValidationError(null);
    changeStep(step - 1);
  };

  const fetchAddressPredictions = async (input: string) => {
    if (!input || input.length < 3 || !isLoaded) {
      setAddressPredictions([]);
      return;
    }

    if (!autocompleteServiceRef.current) {
      autocompleteServiceRef.current = new google.maps.places.AutocompleteService();
    }

    const request: google.maps.places.AutocompletionRequest = {
      input,
      componentRestrictions: { country: 'AU' },
      types: ['address']
    };

    // Add location bias if LPO coordinates are available
    if (lpo?.latitude && lpo?.longitude) {
      const lat = typeof lpo.latitude === 'string' ? parseFloat(lpo.latitude) : lpo.latitude;
      const lng = typeof lpo.longitude === 'string' ? parseFloat(lpo.longitude) : lpo.longitude;
      
      if (!isNaN(lat) && !isNaN(lng)) {
        request.locationBias = {
          radius: 50000, // 50km
          center: { lat, lng }
        };
      }
    }

    setIsSearchingAddress(true);
    
    autocompleteServiceRef.current.getPlacePredictions(request, (predictions, status) => {
      setIsSearchingAddress(false);
      
      if (status === google.maps.places.PlacesServiceStatus.OK && predictions) {
        setAddressPredictions(predictions);
      } else {
        setAddressPredictions([]);
      }
    });
  };

  const handleAddressSelect = (prediction: google.maps.places.AutocompletePrediction) => {
    if (!isLoaded) return;

    if (!placesServiceRef.current) {
      // Need a dummy div for PlacesService if not already created
      const dummyDiv = document.createElement('div');
      placesServiceRef.current = new google.maps.places.PlacesService(dummyDiv);
    }

    placesServiceRef.current.getDetails({
      placeId: prediction.place_id,
      fields: ['address_components', 'geometry']
    }, (place, status) => {
      if (status === google.maps.places.PlacesServiceStatus.OK && place) {
        let subpremise = '';
        let streetNumber = '';
        let route = '';
        let suburb = '';
        let state = '';
        let postcode = '';

        place.address_components?.forEach(component => {
          const types = component.types;
          if (types.includes('subpremise')) subpremise = component.long_name;
          if (types.includes('street_number')) streetNumber = component.long_name;
          if (types.includes('route')) route = component.long_name;
          if (types.includes('locality')) suburb = component.long_name;
          if (types.includes('administrative_area_level_1')) state = component.short_name;
          if (types.includes('postal_code')) postcode = component.long_name;
        });

        const fullStreet = `${streetNumber} ${route}`.trim();
        const location = place.geometry?.location;
        const coordinates = location ? {
          lat: location.lat(),
          lng: location.lng()
        } : undefined;

        setFormData(prev => ({
          ...prev,
          customer: {
            ...prev.customer,
            address: fullStreet,
            address2: subpremise || prev.customer.address2 || '',
            suburb: suburb,
            state: state,
            postcode: postcode,
            coordinates
          }
        }));
        setAddressPredictions([]);
      }
    });
  };


  const generateStops = (data: JobData, lpoData: any) => {
    const stops = [];
    const customerLoc = {
      name: data.customer.company,
      address: data.customer.address,
      address2: data.customer.address2 || '',
      suburb: data.customer.suburb,
      state: data.customer.state,
      postcode: data.customer.postcode,
      lat: data.customer.coordinates?.lat,
      lng: data.customer.coordinates?.lng
    };
    const lpoLoc = {
      name: lpoData?.name || '',
      address: lpoData?.address1 || lpoData?.address || '',
      suburb: lpoData?.city || lpoData?.location || lpoData?.suburb || '',
      state: lpoData?.state || 'NSW',
      postcode: lpoData?.zip || lpoData?.postcode || '',
      lat: lpoData?.latitude,
      lng: lpoData?.longitude
    };

    if (data.service === 'site-to-lpo') {
      stops.push(
        { type: 'pickup', label: 'Pickup Site', locationName: customerLoc.name, address: customerLoc.address, address2: customerLoc.address2, suburb: customerLoc.suburb, state: customerLoc.state, postcode: customerLoc.postcode, lat: customerLoc.lat, lng: customerLoc.lng, sequence: 1, status: 'pending', appJobId: null },
        { type: 'delivery', label: 'Delivery LPO', locationName: lpoLoc.name, address: lpoLoc.address, suburb: lpoLoc.suburb, state: lpoLoc.state, postcode: lpoLoc.postcode, lat: lpoLoc.lat, lng: lpoLoc.lng, sequence: 2, status: 'pending', appJobId: null }
      );
    } else if (data.service === 'lpo-to-site') {
      stops.push(
        { type: 'pickup', label: 'Pickup LPO', locationName: lpoLoc.name, address: lpoLoc.address, suburb: lpoLoc.suburb, state: lpoLoc.state, postcode: lpoLoc.postcode, lat: lpoLoc.lat, lng: lpoLoc.lng, sequence: 1, status: 'pending', appJobId: null },
        { type: 'delivery', label: 'Delivery Site', locationName: customerLoc.name, address: customerLoc.address, address2: customerLoc.address2, suburb: customerLoc.suburb, state: customerLoc.state, postcode: customerLoc.postcode, lat: customerLoc.lat, lng: customerLoc.lng, sequence: 2, status: 'pending', appJobId: null }
      );
    } else if (data.service === 'round-trip') {
      stops.push(
        { type: 'pickup', label: 'Pickup LPO', locationName: lpoLoc.name, address: lpoLoc.address, suburb: lpoLoc.suburb, state: lpoLoc.state, postcode: lpoLoc.postcode, lat: lpoLoc.lat, lng: lpoLoc.lng, sequence: 1, status: 'pending', appJobId: null },
        { type: 'delivery', label: 'Delivery Site', locationName: customerLoc.name, address: customerLoc.address, address2: customerLoc.address2, suburb: customerLoc.suburb, state: customerLoc.state, postcode: customerLoc.postcode, lat: customerLoc.lat, lng: customerLoc.lng, sequence: 2, status: 'pending', appJobId: null },
        { type: 'pickup', label: 'Pickup Site', locationName: customerLoc.name, address: customerLoc.address, address2: customerLoc.address2, suburb: customerLoc.suburb, state: customerLoc.state, postcode: customerLoc.postcode, lat: customerLoc.lat, lng: customerLoc.lng, sequence: 3, status: 'pending', appJobId: null },
        { type: 'delivery', label: 'Delivery LPO', locationName: lpoLoc.name, address: lpoLoc.address, suburb: lpoLoc.suburb, state: lpoLoc.state, postcode: lpoLoc.postcode, lat: lpoLoc.lat, lng: lpoLoc.lng, sequence: 4, status: 'pending', appJobId: null }
      );
    }
    return stops;
  };

  const getShorthandFrequency = (days: string[]) => {
    const map: Record<string, string> = {
      'Monday': 'M',
      'Tuesday': 'T',
      'Wednesday': 'W',
      'Thursday': 'Th',
      'Friday': 'F'
    };
    return days.map(d => map[d] || d).join(',');
  };

  const handleSubmit = async () => {
    if (!lpo) return;
    setIsProcessing(true);
    setProcessingProgress(10);
    setProcessingMessage('Validating request details...');
    setValidationError(null);

    if (isManualReview) {
      setProcessingProgress(30);
      setProcessingMessage('Sending manual review request...');
      try {
        const sendTerritoryEscalation = httpsCallable(functions, 'sendTerritoryEscalation');
        await sendTerritoryEscalation({
          companyData: formData.customer,
          serviceData: {
            serviceName: formData.service.replace(/-/g, ' ').toUpperCase(),
            date: formData.date,
            notes: formData.customer.instructions
          },
          lpoId: lpo.id,
          lpoName: lpo.name
        });
        setProcessingProgress(100);
        setProcessingMessage('Escalation sent!');
        await wait(800);
        setSuccess(true);
        setNetsuiteMessage("Your manual review request has been sent to the dispatch team. They will contact you shortly.");
        return;
      } catch (e: any) {
        console.error("Manual review escalation failed", e);
        setValidationError("Failed to send manual review request. Please try again.");
        setIsProcessing(false);
        return;
      }
    }

    try {
      const isEditing = window.location.search.includes('edit=true');
      const requestId = new URLSearchParams(window.location.search).get('id');

      let nsResult: any = { success: true };
      let effectiveFormData: JobData = formData;

      // 1. Sub-Customer Creation via NetSuite 2527 + ProspectPlus CRM + LPO.Plus (Stage 1) - Only for NEW customers
      if (!isExistingCustomer) {
        setProcessingProgress(25);
        setProcessingMessage('Registering new customer in NetSuite & CRM...');

        try {
          const createCustomerViaCrm = httpsCallable(functions, 'createCustomerViaCrm');
          const crmResponse = await createCustomerViaCrm({
            lpoId: lpo.id,
            lpoName: lpo.companyName || lpo.name || '',
            lpoEmail: lpo.customerEmail || lpo.email || '',
            lpoDetails: {
              lpoServiceAMPORate: lpo.lpoServiceAMPORate,
              lpoServiceAMPOInternalID: lpo.lpoServiceAMPOInternalID,
              lpoServicePMPORate: lpo.lpoServicePMPORate,
              lpoServicePMPOInternalID: lpo.lpoServicePMPOInternalID,
              lpoServiceAMPOPMPORate: lpo.lpoServiceAMPOPMPORate,
              lpoServiceAMPOPMPOInternalID: lpo.lpoServiceAMPOPMPOInternalID,
              lpoServiceAdditionalLPOBagRate: lpo.lpoServiceAdditionalLPOBagRate,
              lpoServiceAdditionalLPOBagInternalID: lpo.lpoServiceAdditionalLPOBagInternalID,
            },
            customer: formData.customer,
            billing: formData.billing,
            jobType: formData.jobType,
            service: formData.service,
            serviceInternalId: formData.serviceInternalId || '',
            serviceRate: formData.serviceRate || '',
            date: formData.date,
            frequency: formData.frequency,
            frequencyShorthand: getShorthandFrequency(formData.frequency),
            preferredTime: formData.preferredTime || '',
            timeConstraintType: formData.timeConstraintType || 'AFTER',
            additionalBagRate: lpo.lpoServiceAdditionalLPOBagRate || '',
          });

          nsResult = (crmResponse.data || {}) as any;
          console.log("createCustomerViaCrm (NetSuite 2527 + CRM) Response:", nsResult);
        } catch (callableErr) {
          console.warn("createCustomerViaCrm callable failed, falling back to direct NetSuite 2527 + ProspectPlus sync:", callableErr);
          const NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2527&deploy=1&compid=1048144&ns-at=AAEJ7tMQJX8dMLsjS5TGMacB9-M8pUB6q50I_ptxbLYqKZ_HR3c";
          const params = new URLSearchParams({
            lpo_id: lpo.id,
            company: formData.customer.company,
            firstName: formData.customer.firstName,
            lastName: formData.customer.lastName,
            email: formData.customer.email,
            phone: formData.customer.phone,
            address: formData.customer.address,
            address2: formData.customer.address2 || "",
            street: formData.customer.address,
            suburb: formData.customer.suburb,
            state: formData.customer.state,
            postcode: formData.customer.postcode,
            lat: (formData.customer.coordinates?.lat || "").toString(),
            lng: (formData.customer.coordinates?.lng || "").toString(),
            service_name: formData.service || "null",
            service_internal_id: formData.serviceInternalId || "null",
            billing: formData.billing,
            jobType: formData.jobType,
            startDate: formData.date,
            frequency: getShorthandFrequency(formData.frequency),
            preferredTime: formData.preferredTime || "",
            timeConstraintType: formData.timeConstraintType || "AFTER"
          });
          const nsResponse = await fetch(`${NETSUITE_API}&${params.toString()}`);
          nsResult = await nsResponse.json();
          console.log("NetSuite Script 2527 Fallback Response:", nsResult);

          if (nsResult.success && nsResult.customerInternalId) {
            try {
              const syncResp = await fetch('https://prospectplus.com.au/api/lpo-plus/create-subcustomer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  lpoId: lpo.id,
                  lpoName: lpo.companyName || lpo.name || '',
                  lpoEmail: lpo.customerEmail || lpo.email || '',
                  existingNumericId: String(nsResult.customerInternalId),
                  customer: formData.customer,
                  billing: formData.billing,
                  jobType: formData.jobType,
                  service: formData.service,
                  serviceInternalId: formData.serviceInternalId || '',
                  serviceRate: formData.serviceRate || '',
                  date: formData.date,
                  frequency: formData.frequency,
                  preferredTime: formData.preferredTime || '',
                  timeConstraintType: formData.timeConstraintType || 'AFTER',
                })
              });
              const syncJson = await syncResp.json();
              if (syncJson.success) {
                nsResult = { ...nsResult, ...syncJson, customerInternalId: String(nsResult.customerInternalId) };
              }
            } catch (syncErr) {
              console.warn("Direct ProspectPlus sync warning:", syncErr);
            }
          }
        }

        if (!nsResult.success) {
          setValidationError(nsResult.message || "Failed to create customer record.");
          setIsProcessing(false);
          return;
        }

        const resolvedCustomerId = nsResult.customerInternalId ? String(nsResult.customerInternalId) : formData.customer.netsuiteId;
        const unprefixed = formData.customer.company.replace(/^lpo\s*-\s*/i, '').trim();
        const resolvedCompanyName = (nsResult.companyName ? nsResult.companyName.replace(/^lpo\s*-\s*/i, '').trim() : unprefixed) || formData.customer.company;

        effectiveFormData = {
          ...formData,
          customer: {
            ...formData.customer,
            company: resolvedCompanyName,
            netsuiteId: resolvedCustomerId,
            franchisee: nsResult.franchisee || formData.customer.franchisee || '',
            franchiseeText: nsResult.franchiseeText || formData.customer.franchiseeText || '',
          },
        };
        setFormData(effectiveFormData);

        // Check if we need to pause for T&C
        const initialStatus = formData.billing === 'lpo' ? 'Active' : "Awaiting T&C's to be Accepted";
        setCustomerStatus(initialStatus);
      }

      const stops = generateStops(effectiveFormData, lpo);

      setProcessingProgress(50);
      setProcessingMessage('Securing job request in database...');
      
      // 2. Local Firestore Job Request
      if (!lpo?.id) {
        throw new Error("LPO ID is missing. Cannot save request.");
      }
      
      // 2.1 Refetch customer status for existing customers to avoid stale T&C state
      let currentCustomerStatus = customerStatus;
      if (isExistingCustomer) {
        try {
          const custQ = query(
            collection(db, `lpo/${lpo.id}/customers`), 
            where('companyName', '==', effectiveFormData.customer.company)
          );
          const custSnap = await getDocs(custQ);
          if (!custSnap.empty) {
            currentCustomerStatus = custSnap.docs[0].data().status || "Active";
            setCustomerStatus(currentCustomerStatus);
          }
        } catch (e) {
          console.error("Failed to refetch customer status during submission", e);
        }
      }

      let finalRequestId = requestId;
      const isActuallyActive = (isExistingCustomer && currentCustomerStatus === 'Active') || 
                               (!isExistingCustomer && effectiveFormData.billing === 'lpo');
      
      const initialRequestStatus = isActuallyActive ? 'pending' : 'awaiting-activation';

      const resolvedNetsuiteCustomerId = (nsResult.customerInternalId || effectiveFormData.customer.netsuiteId)
        ? String(nsResult.customerInternalId || effectiveFormData.customer.netsuiteId)
        : null;

      if (isEditing && requestId) {
        const cleanUpdate = JSON.parse(JSON.stringify({
          ...effectiveFormData,
          stops,
          isExistingCustomer,
          netsuiteCustomerId: resolvedNetsuiteCustomerId,
          appJobGroupId: null,
          syncedWithNetSuite: null,
          status: initialRequestStatus,
          jobAcceptedCustInternalId: null
        }));

        const sysMessage = {
          id: Date.now().toString(),
          sender: 'system',
          text: `Job request updated. New date: ${effectiveFormData.date}`,
          timestamp: new Date().toISOString()
        };

        await updateDoc(doc(db, 'requests', requestId), {
          ...cleanUpdate,
          updatedAt: serverTimestamp(),
          chat: arrayUnion(sysMessage)
        });
        localStorage.removeItem('edit_request_draft');
      } else {
        const cleanData = JSON.parse(JSON.stringify({
          ...effectiveFormData,
          stops,
          lpo_id: lpo.id,
          isExistingCustomer,
          additionalBagRate: lpo.lpoServiceAdditionalLPOBagRate || null,
          netsuiteCustomerId: resolvedNetsuiteCustomerId,
          status: initialRequestStatus,
          jobAcceptedCustInternalId: null,
          skippedDates: [],
          recurrenceStatus: 'active',
          chat: []
        }));

        const requestPayload = {
          ...cleanData,
          appJobGroupId: null,
          syncedWithNetSuite: null,
          createdAt: serverTimestamp()
        };

        const docRef = await addDoc(collection(db, 'requests'), requestPayload);
        finalRequestId = docRef.id;
        setCreatedRequestId(finalRequestId);
      }

      setProcessingProgress(80);
      setProcessingMessage('Synchronising job data...');

      // 3. Second NetSuite API (Job Confirmation with Request ID)
      const SECOND_NETSUITE_API = "https://1048144.extforms.netsuite.com/app/site/hosting/scriptlet.nl?script=2528&deploy=1&compid=1048144&ns-at=AAEJ7tMQM_E8dKF2qjDMy9ESy5q883g7xrb8uKwfgGOku62wheU";
      try {
        const customer_id = nsResult.customerInternalId || formData.customer.netsuiteId || "";
        const address2Param = effectiveFormData.customer.address2 ? `&address2=${encodeURIComponent(effectiveFormData.customer.address2)}` : "";
        const confirmResponse = await fetch(`${SECOND_NETSUITE_API}&request_id=${finalRequestId}&lpo_id=${lpo.id}&customer_id=${customer_id}${address2Param}`);
        const confirmResult = await confirmResponse.json();
        if (confirmResult.success && confirmResult.message) {
          setNetsuiteMessage(confirmResult.message);
        }
      } catch (e) {
        console.error("Secondary NetSuite sync failed", e);
      }

      setProcessingProgress(100);
      setProcessingMessage('Finalising booking...');
      await wait(800);

      // Now update the UI state based on the calculated status
      if (initialRequestStatus !== 'pending') {
        setIsAwaitingTC(true);
      } else {
        setSuccess(true);
      }
    } catch (error) {
      console.error("Error saving job request:", error);
      setValidationError("A technical error occurred during submission. Please try again.");
    } finally {
      setIsProcessing(false);
    }
  };

  const checkManualStatus = async () => {
    if (!lpo || !formData.customer.company) return;
    setLoading(true);
    try {
      const cleanCompanyName = formData.customer.company.replace(/^lpo\s*-\s*/i, '').trim();
      let q = query(
        collection(db, `lpo/${lpo.id}/customers`), 
        where('companyName', '==', cleanCompanyName)
      );
      let snap = await getDocs(q);
      if (snap.empty && cleanCompanyName !== formData.customer.company) {
        q = query(
          collection(db, `lpo/${lpo.id}/customers`), 
          where('companyName', '==', formData.customer.company)
        );
        snap = await getDocs(q);
      }
      if (!snap.empty) {
        const c = snap.docs[0].data();
        setCustomerStatus(c.status || "Active");
        if (c.status === "Active") {
          setIsAwaitingTC(false);
          // If we already created a request, update its status in the database.
          if (createdRequestId) {
            await updateDoc(doc(db, 'requests', createdRequestId), {
              status: 'pending',
              activatedAt: serverTimestamp(),
              activationReason: "Manual verification"
            });
            setSuccess(true);
          } else {
            handleSubmit();
          }
        }
      }
    } catch (e) {
      console.error("Failed to check status", e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="new-job-premium">
      <div className="mesh-bg">
        <div className="blob blob-1"></div>
        <div className="blob blob-2"></div>
        <div className="blob blob-3"></div>
      </div>

      <div className="form-container">
        {isProcessing ? (
          <div className="success-view-premium fade-in">
            <div className="success-card glass processing-card">
              <div className="processing-icon-area">
                <div className="processing-spinner">
                   <div className="spinner-ring"></div>
                   <Rocket size={32} className="rocket-icon" />
                </div>
              </div>
              <div className="success-text">
                <h2>Booking your Job</h2>
                <p>We're processing your request and updating our dispatch system. <strong>This can take a moment.</strong></p>
              </div>

              <div className="progress-container-premium">
                <div className="progress-label-row">
                  <span className="current-status">{processingMessage}</span>
                  <span className="percentage">{processingProgress}%</span>
                </div>
                <div className="progress-bar-bg">
                  <div 
                    className="progress-bar-fill" 
                    style={{ width: `${processingProgress}%` }}
                  ></div>
                </div>
                <div className="steps-indicator">
                   <div className={`step-dot ${processingProgress >= 25 ? 'done' : 'active'}`}></div>
                   <div className={`step-dot ${processingProgress >= 50 ? 'done' : processingProgress >= 25 ? 'active' : ''}`}></div>
                   <div className={`step-dot ${processingProgress >= 80 ? 'done' : processingProgress >= 50 ? 'active' : ''}`}></div>
                   <div className={`step-dot ${processingProgress >= 100 ? 'done' : processingProgress >= 80 ? 'active' : ''}`}></div>
                </div>
              </div>
            </div>
          </div>
        ) : success ? (
          <div className="success-view-premium fade-in">
            <div className="success-card glass">
              <div className="success-icon-animation">
                <CheckCircle2 size={80} strokeWidth={2.5} className="pulse-icon" />
              </div>
              <div className="success-text">
                <h2>Request Sent!</h2>
                {netsuiteMessage ? (
                  <p>{netsuiteMessage}</p>
                ) : (
                  <p>The job request for <strong>{formData.customer.company}</strong> has been sent to the operator for review.</p>
                )}
                <p className="sub-hint">You can track the progress and coordinate with the operator via the chat links in your Job Manager.</p>
              </div>
              <div className="success-actions-premium">
                <button onClick={() => window.location.href = '/dashboard'} className="btn-primary flex-1 shadow-teal">
                   VIEW PENDING REQUESTS
                </button>
                <button onClick={() => window.location.reload()} className="btn-secondary full-width">
                   REQUEST ANOTHER JOB
                </button>
              </div>
            </div>
          </div>
        ) : isAwaitingTC ? (
          <div className="success-view-premium fade-in">
            <div className="success-card glass tc-waiting">
              <div className="success-icon-animation">
                <Clock size={80} strokeWidth={2.5} className="pulse-icon warning" />
              </div>
              <div className="success-text">
                <h2>T&C Acceptance Pending</h2>
                <p>The customer <strong>{formData.customer.company}</strong> has been created, but they must accept the Terms & Conditions before you can request a job.</p>
                <p className="sub-hint">As soon as the status changes to "Active" in NetSuite, you can proceed with the request.</p>
              </div>
              
              <div className="status-progress">
                <div className="progress-label">CURRENT STATUS</div>
                <div className="status-pill warning">AWAITING T&C</div>
              </div>

              <div className="success-actions-premium">
                <button 
                  onClick={checkManualStatus} 
                  className="btn-primary flex-1 shadow-teal"
                  disabled={loading}
                >
                   {loading ? 'CHECKING...' : 'REFRESH STATUS'}
                </button>
                <button onClick={() => window.location.reload()} className="btn-secondary">
                   CANCEL
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <header className="form-header">
              <div className="header-icon-pill">
                <Rocket size={20} />
              </div>
              <h1>Book a Job</h1>
              <p>Create a service job for your customers in seconds.</p>
            </header>

            <div className="step-tracker">
              {[1, 2, 3].map((s) => (
                <div key={s} className={`step-item ${step === s ? 'active' : step > s ? 'completed' : ''}`}>
                  <div className="step-circle">{step > s ? <CheckCircle2 size={16} /> : s}</div>
                  <span className="step-label">{s === 1 ? 'Site' : s === 2 ? 'Service' : 'Review'}</span>
                  {s < 3 && <div className="step-connector"></div>}
                </div>
              ))}
            </div>

            <div className={`step-container ${animating ? 'fade-out' : 'fade-in'}`}>
              {step === 1 && (
                <div className="glass-card step-card">
                  <div className="card-top-info">
                    <Building2 size={20} />
                    <h3>Site Information</h3>
                  </div>

                  {/* Admin Target LPO Assignment for New Customer */}
                  {!isExistingCustomer && isAdmin && allLpos.length > 0 && (
                    <div className="admin-lpo-selection-banner glass fade-in">
                      <div className="assign-header">
                        <div className="assign-icon-box">
                          <Building2 size={18} />
                        </div>
                        <div className="assign-text">
                          <span className="assign-tag">ADMIN ASSIGNMENT</span>
                          <h4>Target LPO Facility</h4>
                          <p>Select which LPO this new subcustomer and job will belong to.</p>
                        </div>
                      </div>
                      <div className="assign-select-wrapper">
                        <CustomSelect
                          value={selectedLpoId}
                          onChange={(val) => {
                            setSelectedLpoId(val);
                          }}
                          options={allLpos.map(l => ({
                            value: l.id,
                            label: l.name || l.location || l.id,
                            icon: <Building2 size={14} />
                          }))}
                          placeholder="Select LPO Facility"
                          className="lpo-select-main"
                          searchable={true}
                        />
                      </div>
                    </div>
                  )}

                  {/* Prominent Linked LPO Display for Selected Subcustomer or Active LPO */}
                  {(isExistingCustomer || !isAdmin) && lpo && (
                    <div className="linked-lpo-card glass fade-in">
                      <div className="linked-lpo-icon-box">
                        <Building2 size={22} className="text-gold" />
                      </div>
                      <div className="linked-lpo-content">
                        <div className="linked-lpo-tag">
                          <span className="live-dot"></span>
                          <span>{isExistingCustomer ? 'LINKED LPO FACILITY' : 'ACTIVE LPO FACILITY'}</span>
                        </div>
                        <h4 className="linked-lpo-title">{lpo.name || lpo.location || lpo.id}</h4>
                        <p className="linked-lpo-subtitle">
                          <MapPin size={13} />
                          <span>{(lpo.address1 || lpo.address || 'Address on file')}, {(lpo.city || lpo.suburb || lpo.location || '')} {lpo.state || ''} {lpo.zip || lpo.postcode || ''}</span>
                        </p>
                      </div>
                      {isAdmin && allLpos.length > 1 && (
                        <div className="linked-lpo-reassign">
                          <label className="reassign-label">Switch LPO</label>
                          <CustomSelect
                            value={selectedLpoId}
                            onChange={(val) => {
                              setSelectedLpoId(val);
                            }}
                            options={allLpos.map(l => ({
                              value: l.id,
                              label: l.name || l.location || l.id,
                              icon: <Building2 size={14} />
                            }))}
                            className="lpo-select-compact"
                            searchable={true}
                          />
                        </div>
                      )}
                    </div>
                  )}

                  <div className="input-grid">
                    <div className="input-pill full has-suggestions">
                      <Building2 size={18} />
                      <input 
                        type="text" 
                        placeholder="Company Name" 
                        value={formData.customer.company}
                        onChange={(e) => {
                          setFormData({...formData, customer: {...formData.customer, company: e.target.value}});
                          setIsExistingCustomer(false);
                        }}
                      />
                      {searchResults.length > 0 && (
                        <div className="match-badge">
                          <Sparkles size={14} className="sparkle-icon" />
                          <span>SAVED</span>
                        </div>
                      )}
                      {searchResults.length > 0 && (
                        <div className="search-dropdown glass floating-dropdown">
                          <div className="dropdown-header">
                            <Database size={12} />
                            <span>MATCHED FROM ADDRESS BOOK</span>
                          </div>
                          {searchResults.map(c => (
                            <div key={`${c.lpo_id || 'lpo'}_${c.id}`} className="search-item-premium" onClick={() => selectCustomer(c)}>
                              <div className="item-info">
                                <div className="company-name-row">
                                  <span className="company-name">{c.companyName || c.company_name}</span>
                                  {(c.lpoName || (isAdmin && c.lpo_id)) && (
                                    <span className="lpo-badge-mini" title={`Linked to ${c.lpoName || c.lpo_id}`}>
                                      <Building2 size={11} />
                                      <span>LPO: {c.lpoName || c.lpo_id}</span>
                                    </span>
                                  )}
                                </div>
                                <div className="sub">{(c.city || c.address?.suburb)}, {(c.zip || c.address?.postcode)}</div>
                              </div>
                              <div className="item-action">
                                <span>SELECT CLIENT</span>
                                <ChevronRight size={14} />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="input-pill half">
                      <User size={18} />
                      <input 
                        type="text" 
                        placeholder="First Name"
                        value={formData.customer.firstName}
                        onChange={(e) => setFormData({...formData, customer: {...formData.customer, firstName: e.target.value}})}
                      />
                    </div>
                    <div className="input-pill half">
                      <User size={18} />
                      <input 
                        type="text" 
                        placeholder="Last Name"
                        value={formData.customer.lastName}
                        onChange={(e) => setFormData({...formData, customer: {...formData.customer, lastName: e.target.value}})}
                      />
                    </div>
                    <div className="input-pill">
                      <Mail size={18} />
                      <input 
                        type="email" 
                        placeholder="Email Address"
                        value={formData.customer.email}
                        onChange={(e) => setFormData({...formData, customer: {...formData.customer, email: e.target.value}})}
                      />
                    </div>
                    <div className="input-pill">
                      <Phone size={18} />
                      <input 
                        type="tel" 
                        placeholder="Phone Number"
                        value={formData.customer.phone}
                        onChange={(e) => setFormData({...formData, customer: {...formData.customer, phone: e.target.value}})}
                      />
                    </div>

                    <div className="input-pill full has-suggestions">
                      <MapPin size={18} />
                      <input 
                        type="text" 
                        placeholder="Start typing address..."
                        value={formData.customer.address}
                        onChange={(e) => {
                          const val = e.target.value;
                          setFormData(prev => ({
                            ...prev,
                            customer: { ...prev.customer, address: val }
                          }));
                          fetchAddressPredictions(val);
                        }}
                      />
                      {addressPredictions.length > 0 && (
                        <div className="search-dropdown glass floating-dropdown address-suggestions">
                          <div className="dropdown-header">
                            <MapPin size={12} />
                            <span>ADDRESS SUGGESTIONS</span>
                          </div>
                          {addressPredictions.map(p => (
                            <div key={p.place_id} className="search-item-premium address-item" onClick={() => handleAddressSelect(p)}>
                              <div className="item-info">
                                <div className="main-text">{p.structured_formatting.main_text}</div>
                                <div className="secondary-text">{p.structured_formatting.secondary_text}</div>
                              </div>
                              <div className="item-action">
                                <span>SELECT</span>
                                <ChevronRight size={14} />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="input-pill full">
                      <Building2 size={18} />
                      <input 
                        type="text" 
                        placeholder="Unit / Level / Suite (Optional)"
                        value={formData.customer.address2 || ''}
                        onChange={(e) => setFormData({...formData, customer: {...formData.customer, address2: e.target.value}})}
                      />
                    </div>

                    <div className="input-pill read-only">
                      <input 
                        type="text" 
                        placeholder="Suburb"
                        className="no-icon"
                        value={formData.customer.suburb}
                        readOnly
                      />
                      <Lock size={14} className="lock-icon" />
                    </div>
                    <div className="input-pill half read-only">
                      <input 
                        type="text" 
                        placeholder="State"
                        className="no-icon"
                        value={formData.customer.state}
                        readOnly
                      />
                      <Lock size={14} className="lock-icon" />
                    </div>
                    <div className="input-pill half read-only">
                      <input 
                        type="text" 
                        placeholder="Postcode"
                        className="no-icon"
                        value={formData.customer.postcode}
                        readOnly
                      />
                      <Lock size={14} className="lock-icon" />
                    </div>
                    <div className="input-pill full area">
                      <textarea 
                        placeholder="Special Instructions (Optional)"
                        rows={2}
                        value={formData.customer.instructions}
                        onChange={(e) => setFormData({...formData, customer: {...formData.customer, instructions: e.target.value}})}
                      />
                    </div>
                  </div>

                  {validationError && (
                    <div className="error-pill-container fade-in">
                      <div className="error-pill glass">
                        <Info size={16} />
                        {validationError}
                      </div>
                      {validationError.includes("outside our coverage") && (
                        <button 
                          className="manual-review-btn glass"
                          onClick={() => {
                            setIsManualReview(true);
                            setValidationError(null);
                            setTimeout(() => handleNext(), 0);
                          }}
                        >
                          <Sparkles size={14} />
                          Address outside coverage? Request Manual Review
                        </button>
                      )}
                    </div>
                  )}

                  <button className="btn-primary w-full shadow-teal" onClick={handleNext}>
                    VERIFY ADDRESS <ChevronRight size={18} />
                  </button>
                </div>
              )}

              {step === 2 && (
                <div className="glass-card step-card">
                  <div className="card-top-info">
                    <ClipboardList size={20} />
                    <h3>Service & Schedule</h3>
                  </div>

                  <div className="selection-group">
                    <label className="group-label">Billing Option</label>
                    {isExistingCustomer && (
                      <div className="locked-badge fade-in">
                         <Lock size={12} />
                         <span>LOCKED BY CUSTOMER HUB</span>
                      </div>
                    )}
                    <div className={`billing-grid two-cols ${isExistingCustomer ? 'locked-group' : ''}`}>
                       {[
                         { id: 'customer', label: 'Customer Pays' },
                         { id: 'lpo', label: 'LPO Pays' }
                       ].map(opt => (
                         <button 
                           key={opt.id}
                           className={`billing-btn glass ${formData.billing === opt.id ? 'active' : ''}`}
                           onClick={() => !isExistingCustomer && setFormData({...formData, billing: opt.id as BillingOption})}
                           disabled={isExistingCustomer && formData.billing !== opt.id}
                           style={isExistingCustomer && formData.billing !== opt.id ? { opacity: 0.5, cursor: 'not-allowed' } : {}}
                         >
                           <CreditCard size={18} />
                           {opt.label}
                         </button>
                       ))}
                    </div>
                    {isExistingCustomer && (
                      <p className="field-hint mini">Billing for this client is permanently set to {formData.billing.toUpperCase()} as per their Customer Hub profile.</p>
                    )}
                  </div>

                  <div className="selection-group">
                    <label className="group-label">Pickup & Delivery Type</label>
                    <div className="service-grid">
                      {[
                        { id: 'site-to-lpo', label: 'Site ➔ LPO', icon: Truck, price: '$10.00' },
                        { id: 'lpo-to-site', label: 'LPO ➔ Site', icon: Truck, price: '$10.00', flip: true },
                        { id: 'round-trip', label: 'Round Trip', icon: Repeat, price: '$20.00' }
                      ].filter(srv => availableServices.some(as => as.id === srv.id))
                       .map(srv => {
                         const metadata = availableServices.find(as => as.id === srv.id);
                         const displayPrice = metadata ? `$${parseFloat(metadata.rate).toFixed(2)}` : srv.price;
                         
                         return (
                           <button 
                             key={srv.id}
                             className={`service-btn glass ${formData.service === srv.id ? 'active' : ''}`}
                             onClick={() => setFormData({
                               ...formData, 
                               service: srv.id as ServiceType,
                               serviceInternalId: metadata?.internalId,
                               serviceRate: metadata?.rate
                             })}
                           >
                             <srv.icon size={28} style={srv.flip ? { transform: 'scaleX(-1)' } : {}} />
                             <span className="srv-label">{srv.label}</span>
                             <strong className="srv-price">{displayPrice}</strong>
                           </button>
                         );
                       })}
                    </div>
                    {availableServices.length === 0 && (
                      <div className="error-pill glass">
                        <Info size={16} />
                        No services are currently configured for this customer in NetSuite.
                      </div>
                    )}
                  </div>

                  <div className="date-time-row">
                    <div className="selection-group flex-1">
                      <label className="group-label">Booking Date</label>
                       <div className="custom-booking-date">
                         <CustomDatePicker 
                           value={formData.date}
                           min={formatDateForInput(getDefaultBookingDate())}
                           onChange={(val) => setFormData({...formData, date: val})}
                         />
                       </div>
                    </div>

                    <div className="selection-group flex-1">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <label className="group-label" style={{ margin: 0 }}>Service Time (Optional)</label>
                        <div className="time-constraint-toggle" style={{ display: 'flex', gap: '4px', background: 'var(--cream-warm)', padding: '2px 4px', borderRadius: '10px' }}>
                          <button 
                            type="button"
                            className={`type-tab ${formData.timeConstraintType === 'AFTER' || !formData.timeConstraintType ? 'active' : ''}`}
                            style={{
                              padding: '3px 10px',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              borderRadius: '7px',
                              border: 'none',
                              cursor: 'pointer',
                              background: (formData.timeConstraintType === 'AFTER' || !formData.timeConstraintType) ? 'var(--ink)' : 'transparent',
                              color: (formData.timeConstraintType === 'AFTER' || !formData.timeConstraintType) ? 'white' : 'var(--ink-soft)',
                              transition: 'all 0.2s ease'
                            }}
                            onClick={() => setFormData({...formData, timeConstraintType: 'AFTER'})}
                          >
                            AFTER
                          </button>
                          <button 
                            type="button"
                            className={`type-tab ${formData.timeConstraintType === 'ON' ? 'active' : ''}`}
                            style={{
                              padding: '3px 10px',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              borderRadius: '7px',
                              border: 'none',
                              cursor: 'pointer',
                              background: formData.timeConstraintType === 'ON' ? 'var(--ink)' : 'transparent',
                              color: formData.timeConstraintType === 'ON' ? 'white' : 'var(--ink-soft)',
                              transition: 'all 0.2s ease'
                            }}
                            onClick={() => setFormData({...formData, timeConstraintType: 'ON'})}
                          >
                            ON
                          </button>
                        </div>
                      </div>
                      <div className="custom-booking-time">
                        <CustomTimePicker 
                          value={formData.preferredTime}
                          onChange={(val) => setFormData({...formData, preferredTime: val})}
                        />
                      </div>
                      <p className="field-hint">
                        {formData.timeConstraintType === 'ON' 
                          ? 'Specify a time if the job must be performed ON this time. Leave blank if operator can attend anytime during business hours.' 
                          : 'Specify a time only if the job needs to be completed on or after a certain time (e.g., when items are ready for collection). Leave blank if operator can attend anytime.'}
                      </p>
                    </div>
                  </div>
                  
                  {lpo?.lpoServiceAdditionalLPOBagRate && (
                    <div className="alert-wrapper" style={{ marginTop: '0', marginBottom: '24px' }}>
                      <div className="alert-pill glass success w-full" style={{ display: 'flex', width: '100%', padding: '16px', gap: '12px' }}>
                        <Info size={18} />
                        <div style={{ textAlign: 'left' }}>
                          <div style={{ fontWeight: 800, fontSize: '0.8rem', textTransform: 'uppercase', marginBottom: '2px' }}>Additional LPO Bag</div>
                          <p style={{ margin: 0, fontSize: '0.85rem', opacity: 0.8 }}>An additional bag fee of <strong>${parseFloat(lpo.lpoServiceAdditionalLPOBagRate).toFixed(2)}</strong> will be applied for each individual bag after the 1st bag.</p>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="alert-wrapper">
                    {new Date().getHours() < 12 ? (
                      <div className="alert-pill glass success">
                        <Info size={14} /> Same-day pickup available before 12:00 PM
                      </div>
                    ) : (
                      <div className="alert-pill glass warning">
                        <Info size={14} /> Today is closed (Past 12:00 PM). Booking for next business day.
                      </div>
                    )}
                  </div>

                  <div className="selection-group recurring-section">
                    <label className="group-label">Is this a recurring job?</label>
                    <div className="job-type-tabs glass small-tabs">
                       <button 
                        className={`type-tab ${formData.jobType === 'one-off' ? 'active' : ''}`}
                        onClick={() => setFormData({...formData, jobType: 'one-off', frequency: []})}
                       >
                         No
                       </button>
                       <button 
                        className={`type-tab ${formData.jobType === 'scheduled' ? 'active' : ''}`}
                        onClick={() => setFormData({...formData, jobType: 'scheduled', frequency: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']})}
                       >
                         Yes
                       </button>
                    </div>

                    {formData.jobType === 'scheduled' && (
                      <div className="frequency-picker fade-in">
                        <div className="flex-between">
                          <label className="group-label sub">Select Frequency (Weekdays Only)</label>
                        </div>
                        <div className="frequency-grid weekdays-only">
                          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map(day => (
                            <button
                              key={day}
                              className={`freq-pill ${formData.frequency.includes(day) ? 'active' : ''}`}
                              onClick={() => {
                                const newFreq = formData.frequency.includes(day)
                                  ? formData.frequency.filter(d => d !== day)
                                  : [...formData.frequency, day];
                                setFormData({...formData, frequency: newFreq});
                              }}
                            >
                              {day}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {validationError && (
                    <div className="error-pill glass">
                      <Info size={16} />
                      {validationError}
                    </div>
                  )}

                  <div className="form-actions">
                    <button className="btn-secondary" onClick={handleBack}><ChevronLeft size={20} /> BACK</button>
                    <button className="btn-primary flex-1 shadow-teal" onClick={handleNext}>NEXT <ChevronRight size={20} /></button>
                  </div>
                </div>
              )}

              {step === 3 && (
                <div className="glass-card step-card confirmation">
                  <div className="card-top-info">
                    <ClipboardList size={20} />
                    <h3>Final Confirmation</h3>
                  </div>

                  <div className="voucher-card glass">
                    <div className="voucher-header">
                       <div className="v-logo">mailplus</div>
                       <div className="v-badge">JOB BOOKING</div>
                    </div>
                    <div className="voucher-body">
                      <div className="v-row">
                        <span className="v-label">CUSTOMER</span>
                        <span className="v-val">{formData.customer.company}</span>
                      </div>
                      <div className="v-row">
                        <span className="v-label">TYPE</span>
                        <span className="v-val">{formData.jobType.replace(/-/g, ' ').toUpperCase()}</span>
                      </div>
                      {formData.jobType === 'scheduled' && (
                        <div className="v-row">
                          <span className="v-label">FREQUENCY</span>
                          <span className="v-val">{formData.frequency.join(', ')}</span>
                        </div>
                      )}
                      <div className="v-row">
                        <span className="v-label">SERVICE</span>
                        <span className="v-val">{formData.service.replace(/-/g, ' ').toUpperCase()}</span>
                      </div>
                      <div className="v-row">
                        <span className="v-label">{formData.jobType === 'scheduled' ? 'START DATE' : 'SCHEDULED'}</span>
                        <span className="v-val">{formData.date}</span>
                      </div>
                      {formData.preferredTime && (
                        <div className="v-row">
                          <span className="v-label">SERVICE {formData.timeConstraintType === 'ON' ? 'ON' : 'AFTER'}</span>
                          <span className="v-val">{formData.preferredTime}</span>
                        </div>
                      )}
                      <div className="v-row total">
                        <span className="v-label">TOTAL PRICE</span>
                        <span className="v-val">{formData.serviceRate ? `$${parseFloat(formData.serviceRate).toFixed(2)}` : (formData.service === 'round-trip' ? '$20.00' : '$10.00')}</span>
                      </div>
                    </div>
                    <div className="voucher-footer">
                       Valid for lodgement at {lpo?.name || 'Rouse Hill LPO'}
                    </div>
                  </div>

                  {isManualReview && (
                    <div className="alert-pill glass warning w-full mb-6" style={{ display: 'flex', width: '100%', marginBottom: '24px', padding: '16px' }}>
                      <Info size={18} />
                      <p style={{ margin: 0 }}>This address is outside your standard territory. Your request will be sent to the dispatch team for manual review.</p>
                    </div>
                  )}

                  <div className="form-actions">
                    <button className="btn-text" onClick={handleBack}>Modify Selection</button>
                    <button 
                      className="btn-primary flex-1 shadow-teal" 
                      onClick={handleSubmit}
                      disabled={loading}
                    >
                      {loading ? 'PROCESSING...' : (isManualReview ? 'SUBMIT FOR MANUAL REVIEW' : 'REQUEST JOB')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <style>{`
        .new-job-premium {
          position: relative;
          min-height: 100vh;
          overflow-x: hidden;
          background: var(--offwhite);
          padding-bottom: 60px;
        }

        .mesh-bg {
          position: fixed;
          top: 0; left: 0; right: 0; bottom: 0;
          z-index: 0; filter: blur(100px); opacity: 0.6;
        }
        .blob {
          position: absolute; width: 600px; height: 600px; border-radius: 50%;
          background: var(--cream-warm); animation: blobPulse 20s infinite alternate;
        }
        .blob-1 { top: -100px; right: -100px; }
        .blob-2 { bottom: -150px; left: -100px; background: var(--cream-warm); }
        .blob-3 { top: 30%; left: 30%; width: 300px; height: 300px; background: var(--gold); opacity: 0.2; }

        @keyframes blobPulse {
          0%, 100% { border-radius: 63% 37% 54% 46% / 55% 48% 52% 45%; }
          50% { border-radius: 40% 60% 54% 46% / 49% 60% 40% 51%; }
        }

        .form-container { position: relative; z-index: 1; max-width: 800px; margin: 0 auto; padding: 60px 24px; }
        .form-header { text-align: center; margin-bottom: 48px; }
        .header-icon-pill { width: 48px; height: 48px; background: white; border-radius: 16px; display: flex; align-items: center; justify-content: center; margin: 0 auto 16px; color: var(--ink); box-shadow: 0 8px 24px rgba(26,61,51,0.05); }
        .form-header h1 { font-family: var(--font-headings); font-size: 2.8rem; font-weight: 400; color: var(--ink); letter-spacing: -0.025em; margin-bottom: 8px; }
        .form-header p { font-size: 1.1rem; color: var(--ink-soft); font-weight: 400; }

        .step-tracker { display: flex; justify-content: space-between; max-width: 500px; margin: 0 auto 60px; position: relative; }
        .step-item { display: flex; flex-direction: column; align-items: center; gap: 12px; position: relative; z-index: 2; flex: 1; }
        .step-circle { width: 40px; height: 40px; border-radius: 50%; background: var(--cream-warm); color: var(--ink-soft); display: flex; align-items: center; justify-content: center; font-weight: 500; transition: all 0.3s; border: 2px solid white; font-family: var(--font-ui); }
        .step-item.active .step-circle { background: var(--ink); color: white; transform: scale(1.1); box-shadow: 0 8px 20px rgba(26, 61, 51, 0.2); }
        .step-item.completed .step-circle { background: var(--ink); color: white; }
        .step-label { font-family: var(--font-ui); font-size: 0.6rem; font-weight: 500; text-transform: uppercase; color: var(--ink-soft); letter-spacing: 0.16em; }
        .step-item.active .step-label { color: var(--ink); }
        .step-connector { position: absolute; top: 20px; left: calc(50% + 20px); width: calc(100% - 40px); height: 2px; background: var(--cream-warm); z-index: 1; }
        .step-item.completed .step-connector { background: var(--ink); }

        .error-pill-container { display: flex; flex-direction: column; gap: 8px; margin-bottom: 24px; }
        .manual-review-btn { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 12px; border-radius: 12px; border: 1px dashed var(--gold); color: var(--gold); font-size: 0.8rem; font-weight: 700; cursor: pointer; transition: all 0.2s; background: rgba(234, 240, 68, 0.05); }
        .manual-review-btn:hover { background: rgba(234, 240, 68, 0.1); transform: translateY(-2px); }

        .glass-card { background: rgba(255, 255, 255, 0.7); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.4); border-radius: 32px; padding: 40px; box-shadow: 0 20px 60px rgba(26, 61, 51, 0.05); }
        .card-top-info { display: flex; align-items: center; gap: 12px; margin-bottom: 32px; color: var(--ink); }
        .card-top-info h3 { font-family: var(--font-headings); font-weight: 500; font-size: 1.25rem; margin: 0; }

        .search-dropdown { position: absolute; top: calc(100% + 8px); left: 0; right: 0; max-height: 280px; overflow-y: auto; background: white; border-radius: 20px; padding: 12px; z-index: 1000; box-shadow: 0 20px 50px rgba(26,61,51,0.15); border: 1px solid rgba(26,61,51,0.08); animation: dropdownSlide 0.3s cubic-bezier(0.19, 1, 0.22, 1) forwards; }
        @keyframes dropdownSlide { from { opacity: 0; transform: translateY(-10px); } to { opacity: 1; transform: translateY(0); } }
        
        .dropdown-header { display: flex; align-items: center; gap: 8px; padding: 8px 12px; font-size: 0.65rem; font-weight: 800; color: var(--ink); opacity: 0.6; letter-spacing: 1px; border-bottom: 1px solid var(--cream-warm); margin-bottom: 8px; }
        
        .search-item-premium { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-radius: 14px; cursor: pointer; transition: all 0.2s; margin-bottom: 4px; border: 1px solid transparent; }
        .search-item-premium:hover { background: var(--paper); border-color: var(--cream-warm); transform: translateX(4px); }
        .company-name { font-weight: 800; color: var(--ink); font-size: 1rem; }
        .search-item-premium .sub { font-size: 0.75rem; color: var(--ink-soft); opacity: 0.6; margin-top: 2px; }

        /* Search Item Company Row & LPO Badge */
        .company-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .lpo-badge-mini {
          display: inline-flex; align-items: center; gap: 4px;
          font-family: var(--font-ui); font-size: 0.6rem; font-weight: 700;
          color: var(--ink); background: var(--cream-warm);
          padding: 2px 8px; border-radius: 6px; border: 1px solid rgba(26, 61, 51, 0.08);
        }

        /* Admin LPO Assignment Banner */
        .admin-lpo-selection-banner {
          position: relative;
          z-index: 50;
          display: flex;
          align-items: center;
          justify-content: space-between;
          background: rgba(255, 255, 255, 0.95);
          border: 1px solid var(--cream-warm);
          border-left: 5px solid var(--gold);
          border-radius: 20px;
          padding: 18px 24px;
          margin-bottom: 28px;
          gap: 20px;
        }
        .assign-header { display: flex; align-items: center; gap: 14px; }
        .assign-icon-box {
          width: 42px; height: 42px; border-radius: 12px;
          background: rgba(234, 240, 68, 0.15); color: var(--ink);
          display: flex; align-items: center; justify-content: center;
          flex-shrink: 0;
        }
        .assign-tag {
          font-family: var(--font-ui); font-size: 0.55rem; font-weight: 800;
          color: var(--ink-soft); letter-spacing: 0.1em; text-transform: uppercase;
          display: block; margin-bottom: 2px;
        }
        .assign-text h4 { font-family: var(--font-headings); font-size: 1.05rem; margin: 0 0 2px; color: var(--ink); }
        .assign-text p { font-size: 0.78rem; color: var(--ink-soft); margin: 0; }
        .assign-select-wrapper { min-width: 240px; }
        .lpo-select-main { width: 100%; min-width: 240px; }

        /* Linked LPO Card for Selected Subcustomer */
        .linked-lpo-card {
          position: relative;
          z-index: 50;
          display: flex;
          align-items: center;
          background: rgba(26, 61, 51, 0.04);
          border: 1px solid rgba(26, 61, 51, 0.1);
          border-left: 5px solid var(--ink);
          border-radius: 20px;
          padding: 16px 20px;
          margin-bottom: 28px;
          gap: 16px;
        }
        .linked-lpo-icon-box {
          width: 44px; height: 44px; border-radius: 12px;
          background: var(--ink); color: var(--gold);
          display: flex; align-items: center; justify-content: center;
          flex-shrink: 0;
        }
        .linked-lpo-content { flex: 1; }
        .linked-lpo-tag {
          display: inline-flex; align-items: center; gap: 6px;
          font-family: var(--font-ui); font-size: 0.55rem; font-weight: 800;
          letter-spacing: 0.1em; color: var(--ink-soft); text-transform: uppercase;
          margin-bottom: 2px;
        }
        .live-dot {
          width: 6px; height: 6px; border-radius: 50%;
          background: #10b981; animation: livePulse 2s infinite;
        }
        @keyframes livePulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(1.3); } }
        .linked-lpo-title {
          font-family: var(--font-headings); font-size: 1.1rem;
          color: var(--ink); margin: 0 0 3px; font-weight: 600;
        }
        .linked-lpo-subtitle {
          display: flex; align-items: center; gap: 6px;
          font-size: 0.78rem; color: var(--ink-soft); margin: 0;
        }
        .linked-lpo-reassign { display: flex; flex-direction: column; gap: 4px; min-width: 200px; }
        .reassign-label { font-size: 0.65rem; font-weight: 700; color: var(--ink-soft); text-transform: uppercase; letter-spacing: 0.05em; }
        .lpo-select-compact { font-size: 0.85rem; }
        
        .item-action { display: flex; align-items: center; gap: 6px; font-size: 0.7rem; font-weight: 800; color: var(--ink); opacity: 0; transition: opacity 0.2s; }
        .search-item-premium:hover .item-action { opacity: 1; }
        
        .address-item { padding: 10px 16px; }
        .address-item .main-text { font-weight: 700; color: var(--ink); font-size: 0.95rem; }
        .address-item .secondary-text { font-size: 0.75rem; color: var(--ink-soft); opacity: 0.6; margin-top: 2px; }

        .input-pill.has-suggestions { position: relative; }
        .match-badge { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); background: var(--ink); color: white; padding: 4px 10px; border-radius: 8px; font-size: 0.55rem; font-weight: 900; display: flex; align-items: center; gap: 4px; animation: badgePop 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards; box-shadow: 0 4px 12px rgba(26, 61, 51, 0.1); }
        @keyframes badgePop { from { transform: translateY(-50%) scale(0.5); opacity: 0; } to { transform: translateY(-50%) scale(1); opacity: 1; } }
        .sparkle-icon { animation: sparkleSpin 2s infinite linear; }
        @keyframes sparkleSpin { 0% { transform: rotate(0); } 50% { transform: scale(1.2); } 100% { transform: rotate(360deg); } }

        .input-grid { position: relative; z-index: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 24px; }
        .input-pill { display: flex; align-items: center; gap: 12px; background: white; border-radius: 18px; padding: 12px 20px; border: 1px solid var(--cream-warm); transition: border-color 0.2s; }
        .input-pill:focus-within { border-color: var(--ink); }
        
        .locked-badge { display: inline-flex; align-items: center; gap: 8px; background: var(--cream-warm); color: var(--ink); padding: 8px 16px; border-radius: 12px; font-size: 0.65rem; font-weight: 800; margin-bottom: 24px; border: 1px solid rgba(26, 61, 51, 0.05); }
        .locked-group { pointer-events: none; margin-top: 8px; }
        .field-hint.mini { font-size: 0.7rem; margin-top: 8px; }
        .input-pill.full { grid-column: span 2; }
        .input-pill input, .input-pill textarea { border: none; background: transparent; width: 100%; font-size: 0.95rem; color: var(--ink); font-weight: 500; }
        .input-pill.area textarea { resize: none; margin-top: 8px; }
        .input-pill.read-only { background: var(--paper); }
        .lock-icon { color: var(--ink-soft); }

        .toggle-section { margin-bottom: 32px; }
        .toggle-pill { display: inline-flex; align-items: center; gap: 12px; background: white; padding: 10px 20px; border-radius: 14px; font-weight: 700; color: var(--ink-soft); cursor: pointer; border: 1px solid var(--cream-warm); }

        .error-pill { display: flex; align-items: center; gap: 10px; padding: 14px 20px; border-radius: 16px; background: #fff5f5 !important; color: #c53030; font-weight: 700; font-size: 0.9rem; margin-bottom: 24px; }

        .selection-group { margin-bottom: 40px; }
        .group-label { display: block; font-family: var(--font-ui); font-size: 0.7rem; font-weight: 500; text-transform: uppercase; color: var(--ink-soft); letter-spacing: 0.16em; margin-bottom: 16px; }
        .billing-grid { display: grid; gap: 12px; grid-template-columns: 1fr 1fr; max-width: 500px; margin: 0 auto; }
        .billing-btn { padding: 16px; border-radius: 20px; font-weight: 700; color: var(--ink-soft); display: flex; flex-direction: column; align-items: center; gap: 8px; cursor: pointer; transition: all 0.2s; border: 1px solid var(--cream-warm); background: white; }
        .billing-btn.active { background: var(--ink); color: white; transform: translateY(-4px); box-shadow: 0 10px 25px rgba(26, 61, 51, 0.2); }

        .service-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
        .service-btn { padding: 24px; border-radius: 24px; display: flex; flex-direction: column; align-items: center; gap: 12px; color: var(--ink-soft); cursor: pointer; transition: all 0.3s; border: 1px solid var(--cream-warm); background: white; }
        .service-btn.active { background: white; color: var(--ink); transform: translateY(-6px); box-shadow: 0 20px 40px rgba(26, 61, 51, 0.1); border: 2px solid var(--ink); }
        .srv-label { font-family: var(--font-ui); font-size: 0.6rem; font-weight: 500; opacity: 0.8; text-transform: uppercase; letter-spacing: 0.05em; }
        .srv-price { font-family: var(--font-ui); font-size: 1.4rem; color: var(--ink); font-weight: 500; }

        .date-time-row { display: flex; gap: 20px; margin-bottom: 24px; }
        .date-pill-group { display: flex; align-items: center; gap: 16px; background: white; padding: 14px 24px; border-radius: 20px; border: 1px solid var(--cream-warm); }
        .date-pill-group input { border: none; font-weight: 700; color: var(--ink); }
        .alert-pill { display: inline-flex; align-items: center; gap: 8px; padding: 8px 16px; border-radius: 12px; font-size: 0.75rem; font-weight: 700; margin-top: 16px; }
        .alert-pill.success { color: var(--ink); background: var(--cream-warm); border: 1px solid rgba(26,61,51,0.1); }
        .alert-pill.warning { color: var(--gold); background: var(--cream-warm); border: 1px solid var(--gold); }

        .job-type-tabs { display: flex; gap: 4px; background: var(--cream-warm); padding: 4px; border-radius: 12px; width: fit-content; }
        .type-tab { padding: 8px 24px; border-radius: 10px; border: none; font-weight: 700; color: var(--ink-soft); cursor: pointer; transition: all 0.2s; }
        .type-tab.active { background: white; color: var(--ink); box-shadow: 0 4px 10px rgba(0,0,0,0.05); }

        .frequency-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; margin-top: 16px; }
        .freq-pill { padding: 10px; border-radius: 12px; border: 1px solid var(--cream-warm); background: white; font-weight: 700; color: var(--ink-soft); cursor: pointer; transition: all 0.2s; }
        .freq-pill.active { background: var(--ink); color: white; border-color: var(--ink); }

        .voucher-card { padding: 40px; border-radius: 32px; border: 2px dashed var(--cream-warm); background: white !important; margin-bottom: 40px; }
        .voucher-header { display: flex; justify-content: space-between; border-bottom: 1px solid var(--cream-warm); padding-bottom: 24px; margin-bottom: 32px; }
        .v-logo { font-family: var(--font-headings); font-size: 1.4rem; font-weight: 400; color: var(--ink); }
        .v-badge { font-family: var(--font-ui); background: var(--gold); color: white; padding: 4px 12px; border-radius: 6px; font-weight: 500; font-size: 0.55rem; text-transform: uppercase; letter-spacing: 0.1em; }
        .v-row { display: flex; justify-content: space-between; margin-bottom: 12px; }
        .v-label { font-family: var(--font-ui); font-size: 0.6rem; font-weight: 500; color: var(--ink-soft); text-transform: uppercase; letter-spacing: 0.1em; }
        .v-val { font-weight: 700; color: var(--ink); }
        .v-row.total { margin-top: 24px; padding-top: 24px; border-top: 1px solid var(--cream-warm); }
        .v-row.total .v-val { font-size: 1.5rem; }
        .voucher-footer { text-align: center; font-size: 0.75rem; color: var(--ink-soft); margin-top: 24px; }

        .form-actions { display: flex; gap: 16px; margin-top: 40px; }
        .btn-primary { background: var(--ink); color: white; border: none; padding: 16px 32px; border-radius: 18px; font-weight: 800; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 12px; }
        .btn-secondary { background: white; color: var(--ink); border: 1px solid var(--cream-warm); padding: 16px 32px; border-radius: 18px; font-weight: 800; cursor: pointer; display: flex; align-items: center; gap: 12px; }
        .btn-text { background: transparent; border: none; color: var(--ink-soft); font-weight: 700; cursor: pointer; }

        .success-card.tc-waiting { border-top: 6px solid var(--gold); }
        .pulse-icon.warning { color: var(--gold); }
        .status-progress { margin: 24px 0; background: var(--cream-warm); padding: 16px; border-radius: 16px; display: flex; flex-direction: column; align-items: center; gap: 8px; }
        .progress-label { font-size: 0.6rem; font-weight: 900; color: var(--gold); letter-spacing: 1px; }

        .fade-in { animation: fadeIn 0.4s ease-out forwards; }
        .fade-out { animation: fadeOut 0.3s ease-in forwards; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes fadeOut { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(-10px); } }

        @media (max-width: 700px) {
          .form-container { padding: 32px 16px; }
          .form-header { margin-bottom: 32px; }
          .form-header h1 { font-size: 1.8rem; }
          .form-header p { font-size: 0.9rem; }
          .header-icon-pill { width: 36px; height: 36px; margin-bottom: 12px; }
          
          .step-tracker { margin-bottom: 32px; gap: 8px; }
          .step-circle { width: 32px; height: 32px; font-size: 0.8rem; }
          .step-label { font-size: 0.5rem; }
          .step-connector { top: 16px; left: calc(50% + 16px); width: calc(100% - 32px); }

          .glass-card { padding: 20px; border-radius: 24px; }
          .card-top-info { margin-bottom: 20px; }
          .card-top-info h3 { font-size: 1.1rem; }

          .input-grid { grid-template-columns: 1fr; gap: 12px; }
          .input-pill.full { grid-column: span 1; }
          .input-pill { padding: 10px 16px; border-radius: 14px; gap: 8px; }
          .input-pill input, .input-pill textarea { font-size: 0.85rem; }
          
          .selection-group { margin-bottom: 32px; }
          .billing-grid { grid-template-columns: 1fr 1fr; gap: 10px; }
          .billing-btn { padding: 12px; border-radius: 16px; }
          
          .service-grid { grid-template-columns: 1fr; gap: 12px; }
          .service-btn { padding: 16px; border-radius: 20px; }
          .srv-price { font-size: 1.2rem; }

          .date-time-row { flex-direction: column; gap: 12px; }
          .date-pill-group { padding: 12px 16px; border-radius: 16px; }
          .frequency-grid { grid-template-columns: repeat(5, 1fr); gap: 6px; }
          .freq-pill { padding: 8px; font-size: 0.7rem; border-radius: 8px; }

          .voucher-card { padding: 20px; border-radius: 24px; margin-bottom: 24px; }
          .voucher-header { padding-bottom: 16px; margin-bottom: 20px; }
          .v-row.total .v-val { font-size: 1.25rem; }

          .form-actions { margin-top: 24px; flex-direction: column; gap: 12px; }
          .btn-primary, .btn-secondary { padding: 14px 24px; border-radius: 14px; font-size: 0.9rem; }
        }

        /* Processing Loader Styles */
        .processing-card { border-top: 6px solid var(--ink); }
        .processing-icon-area { display: flex; justify-content: center; margin-bottom: 24px; }
        .processing-spinner { position: relative; width: 100px; height: 100px; display: flex; align-items: center; justify-content: center; }
        .spinner-ring { position: absolute; width: 100%; height: 100%; border: 4px solid var(--cream-warm); border-top-color: var(--ink); border-radius: 50%; animation: spin 1s infinite linear; }
        .rocket-icon { color: var(--ink); animation: rocketFloat 2s infinite ease-in-out; }
        
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes rocketFloat { 
          0%, 100% { transform: translateY(0) rotate(0deg); } 
          50% { transform: translateY(-10px) rotate(5deg); } 
        }

        .progress-container-premium { width: 100%; margin-top: 32px; }
        .progress-label-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; font-family: var(--font-ui); }
        .current-status { font-size: 0.75rem; font-weight: 700; color: var(--ink); text-transform: uppercase; letter-spacing: 0.5px; }
        .percentage { font-size: 0.8rem; font-weight: 900; color: var(--ink-soft); }
        
        .progress-bar-bg { width: 100%; height: 8px; background: var(--cream-warm); border-radius: 10px; overflow: hidden; margin-bottom: 16px; }
        .progress-bar-fill { height: 100%; background: var(--ink); border-radius: 10px; transition: width 0.5s cubic-bezier(0.4, 0, 0.2, 1); }
        
        .steps-indicator { display: flex; justify-content: space-between; padding: 0 4px; }
        .step-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--cream-warm); transition: all 0.3s; }
        .step-dot.active { background: var(--ink); transform: scale(1.5); box-shadow: 0 0 10px rgba(26,61,51,0.2); }
        .step-dot.done { background: var(--ink); opacity: 0.5; }
      `}</style>
    </div>
  );
};

export default NewJobForm;
