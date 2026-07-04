/**
 * CodeViewer Component
 * Display raw configuration JSON code
 */

import { useState, useEffect } from 'react';
import { Loading } from '@/components/common/Loading';
import { Button } from '@/components/common/Button';
import { Badge } from '@/components/common/Badge';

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

      setCode(result.data.code);
      setPath(result.data.path);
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
    return <Loading />;
  }

  if (error) {
    return (
      <div className="text-red-600 text-sm">
        <p className="font-semibold mb-2">Error Loading Code</p>
        <p>{error}</p>
        <Button onClick={fetchCode} variant="secondary" className="mt-4" size="sm">
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-gray-900">Raw Configuration</h3>
          <p className="text-sm text-gray-500 mt-1 font-mono">{path}</p>
        </div>
        <div className="flex items-center space-x-2">
          {copied && <Badge variant="success">Copied!</Badge>}
          <Button onClick={handleCopy} variant="secondary" size="sm">
            {copied ? 'Copied' : 'Copy to Clipboard'}
          </Button>
          <Button onClick={fetchCode} variant="secondary" size="sm">
            Refresh
          </Button>
        </div>
      </div>

      {/* Info banner */}
      <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg text-blue-800 text-sm">
        <p className="font-semibold mb-1">Read-Only View</p>
        <p>
          This is the actual JSON configuration file. Use the form tabs above to edit
          specific sections safely, or edit this file directly in your code editor.
        </p>
      </div>

      {/* Code display */}
      <div className="relative">
        <pre className="bg-gray-900 text-gray-100 p-4 rounded-lg overflow-x-auto text-sm font-mono leading-relaxed">
          <code>{code}</code>
        </pre>

        {/* Line count badge */}
        <div className="absolute top-2 right-2">
          <Badge variant="default">
            {code.split('\n').length} lines
          </Badge>
        </div>
      </div>

      {/* Warning banner */}
      <div className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg text-yellow-800 text-sm">
        <p className="font-semibold mb-1">Important:</p>
        <p>
          Changes made through the form editor will overwrite this file. Always backup
          your configuration before making significant changes. Backups are automatically
          created in the config folder when you save changes.
        </p>
      </div>
    </div>
  );
}
