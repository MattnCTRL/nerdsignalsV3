/**
 * CodeViewer Component
 * Display raw configuration JSON code
 */

import { useState, useEffect } from 'react';
import { ConfigButton, ConfigBadge, ConfigLoading } from './ConfigUI';

export function CodeViewer() {
  const [code, setCode] = useState<string>('');
  const [path, setPath] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetchCode();
  }, []);

  const fetchCode = async () => {
    try {
      setIsLoading(true);
      setError(null);

      const response = await fetch('/api/config/code');
      if (!response.ok) {
        throw new Error(`Failed to fetch code: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to load configuration code');
      }

      setCode(result.data?.code ?? '');
      setPath(result.data?.path ?? '');
      console.info('[CodeViewer] Configuration code loaded successfully');
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load configuration code';
      setError(errorMessage);
      console.error('[CodeViewer] Failed to load code:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      console.info('[CodeViewer] Configuration code copied to clipboard');
    } catch (err) {
      console.error('[CodeViewer] Failed to copy code:', err);
      setError('Failed to copy to clipboard');
    }
  };

  if (isLoading) {
    return <ConfigLoading text="Loading configuration code..." />;
  }

  if (error) {
    return (
      <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-sm shadow-[0_0_20px_rgba(239,68,68,0.2)]">
        <p className="font-bold mb-2 text-red-300">Error Loading Code</p>
        <p>{error}</p>
        <ConfigButton onClick={fetchCode} variant="secondary" className="mt-4" size="sm">
          Retry
        </ConfigButton>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-bold text-blue-400">Raw Configuration</h3>
          <p className="text-sm text-gray-400 mt-1 font-mono">{path || '—'}</p>
        </div>
        <div className="flex items-center space-x-2">
          {copied && <ConfigBadge variant="success">Copied!</ConfigBadge>}
          <ConfigButton onClick={handleCopy} variant="secondary" size="sm">
            {copied ? 'Copied' : 'Copy to Clipboard'}
          </ConfigButton>
          <ConfigButton onClick={fetchCode} variant="secondary" size="sm">
            Refresh
          </ConfigButton>
        </div>
      </div>

      {/* Info banner */}
      <div className="p-4 bg-blue-500/10 border border-blue-500/30 rounded-lg text-blue-300 text-sm shadow-[0_0_20px_rgba(59,130,246,0.15)]">
        <p className="font-bold mb-1 text-blue-400">Read-Only View</p>
        <p>
          This is the actual JSON configuration file. Use the form tabs above to edit
          specific sections safely, or edit this file directly in your code editor.
        </p>
      </div>

      {/* Code display */}
      <div className="relative">
        <pre className="bg-gray-950/80 border border-blue-500/20 text-gray-100 p-4 rounded-xl overflow-x-auto text-sm font-mono leading-relaxed">
          <code>{code}</code>
        </pre>

        {/* Line count badge */}
        <div className="absolute top-2 right-2">
          <ConfigBadge variant="info">
            {code.split('\n').length} lines
          </ConfigBadge>
        </div>
      </div>

      {/* Warning banner */}
      <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-lg text-amber-300 text-sm shadow-[0_0_15px_rgba(245,158,11,0.1)]">
        <p className="font-bold mb-1 text-amber-400">Important:</p>
        <p>
          Changes made through the form editor will overwrite this file. Always backup
          your configuration before making significant changes. Backups are automatically
          created in the config folder when you save changes.
        </p>
      </div>
    </div>
  );
}
