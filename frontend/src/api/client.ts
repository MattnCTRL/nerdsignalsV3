/**
 * API Client
 * Axios instance with base configuration
 */

import axios from 'axios';

export const apiClient = axios.create({
  baseURL: '/api',
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 10000,
});

// Request interceptor for error handling
apiClient.interceptors.request.use(
  (config) => config,
  (error) => Promise.reject(error)
);

// Response interceptor for error handling
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    // Only log unexpected errors (not rate limiting which is handled by retry logic)
    if (error.response) {
      // Don't spam console with rate limit errors - they're expected during high frequency polling
      if (error.response.status !== 429) {
        console.error(`API Error ${error.response.status}:`, error.config?.url);
      }
    } else if (error.request) {
      console.error('Network Error:', error.config?.url);
    } else {
      console.error('Request Error:', error.message);
    }
    return Promise.reject(error);
  }
);

export default apiClient;
