import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase/config';

/**
 * Proxies a NetSuite Suitelet URL through the `callNetSuite` Cloud Function
 * to avoid browser CORS restrictions on `extforms.netsuite.com`.
 */
export async function callNetSuiteApi<T = any>(url: string): Promise<T> {
  const callNetSuite = httpsCallable<{ url: string }, T>(functions, 'callNetSuite');
  const result = await callNetSuite({ url });
  return result.data;
}
