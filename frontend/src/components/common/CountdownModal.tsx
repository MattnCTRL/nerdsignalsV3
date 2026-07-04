/**
 * CountdownModal Component
 * A modal that counts down before executing an action, with option to abort
 */

import { useEffect, useRef, useState } from 'react';
import { Button } from './Button';

interface CountdownModalProps {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  title?: string;
  message?: string;
  countdownSeconds?: number;
}

export function CountdownModal({
  isOpen,
  onConfirm,
  onCancel,
  title = 'Confirm Action',
  message = 'Starting in...',
  countdownSeconds = 10,
}: CountdownModalProps) {
  const [countdown, setCountdown] = useState(countdownSeconds);
  const [isAborting, setIsAborting] = useState(false);

  // Keep the latest onConfirm without making it an effect dependency:
  // parents pass a new function identity on every render, which would
  // otherwise re-run the effect (and re-fire onConfirm) in a loop.
  const onConfirmRef = useRef(onConfirm);
  useEffect(() => {
    onConfirmRef.current = onConfirm;
  }, [onConfirm]);

  // Guarantees onConfirm fires at most once per modal opening, even if the
  // parent re-renders while the modal stays open (e.g. mutation pending state).
  const hasFiredRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      setCountdown(countdownSeconds);
      setIsAborting(false);
      hasFiredRef.current = false;
      return;
    }

    if (countdown <= 0) {
      if (!hasFiredRef.current) {
        hasFiredRef.current = true;
        onConfirmRef.current();
      }
      return;
    }

    const timer = setTimeout(() => {
      setCountdown((prev) => prev - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [isOpen, countdown, countdownSeconds]);

  const handleAbort = () => {
    setIsAborting(true);
    onCancel();
  };

  if (!isOpen) return null;

  const progressPercent = ((countdownSeconds - countdown) / countdownSeconds) * 100;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 backdrop-blur-sm">
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-2xl p-6 max-w-md w-full mx-4">
        {/* Header */}
        <div className="mb-4">
          <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">
            {title}
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {message}
          </p>
        </div>

        {/* Countdown Display */}
        <div className="mb-6">
          <div className="relative flex items-center justify-center">
            {/* Circular progress ring */}
            <svg className="transform -rotate-90 w-40 h-40">
              <circle
                cx="80"
                cy="80"
                r="70"
                stroke="currentColor"
                strokeWidth="8"
                fill="transparent"
                className="text-gray-200 dark:text-gray-700"
              />
              <circle
                cx="80"
                cy="80"
                r="70"
                stroke="currentColor"
                strokeWidth="8"
                fill="transparent"
                strokeDasharray={`${2 * Math.PI * 70}`}
                strokeDashoffset={`${2 * Math.PI * 70 * (1 - progressPercent / 100)}`}
                className="text-blue-500 transition-all duration-1000 ease-linear"
                strokeLinecap="round"
              />
            </svg>

            {/* Countdown number */}
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center">
                <div className="text-6xl font-bold text-gray-900 dark:text-gray-100">
                  {countdown}
                </div>
                <div className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  seconds
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Warning message */}
        <div className="mb-6 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
          <p className="text-sm text-yellow-800 dark:text-yellow-200 text-center">
            Trading will begin automatically when the countdown reaches zero.
          </p>
        </div>

        {/* Abort button */}
        <div className="flex justify-center">
          <Button
            variant="danger"
            size="lg"
            onClick={handleAbort}
            loading={isAborting}
            fullWidth
          >
            Abort Trading Start
          </Button>
        </div>
      </div>
    </div>
  );
}
