import React, { useEffect, useState } from 'react';
import {
  apiService,
  type ApiTokenInfo,
  type ApiTokenScope,
  type CreatedApiToken,
} from '../services/apiService';

interface ApiTokensModalProps {
  onClose: () => void;
}

const formatTimestamp = (ts: number | null): string => {
  if (ts === null) return 'Never used';
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const ApiTokensModal: React.FC<ApiTokensModalProps> = ({ onClose }) => {
  const [tokens, setTokens] = useState<ApiTokenInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('Claude');
  const [scope, setScope] = useState<ApiTokenScope>('read_write');
  const [creating, setCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState<CreatedApiToken | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTokens = async () => {
    setLoading(true);
    setError(null);
    try {
      setTokens(await apiService.listApiTokens());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load API tokens.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTokens();
  }, []);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a name for the token.');
      return;
    }
    setCreating(true);
    setError(null);
    setCopied(false);
    try {
      const token = await apiService.createApiToken(trimmed, scope);
      setCreatedToken(token);
      setTokens((current) => [
        {
          id: token.id,
          name: token.name,
          scope: token.scope,
          tokenPrefix: token.tokenPrefix,
          createdAt: token.createdAt,
          lastUsedAt: token.lastUsedAt,
        },
        ...current,
      ]);
      setName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create token.');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (token: ApiTokenInfo) => {
    if (!window.confirm(`Revoke "${token.name}"? Anything using it will lose access immediately.`)) {
      return;
    }
    setError(null);
    try {
      await apiService.revokeApiToken(token.id);
      setTokens((current) => current.filter((item) => item.id !== token.id));
      if (createdToken?.id === token.id) setCreatedToken(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke token.');
    }
  };

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Clipboard unavailable. Select and copy the token manually.');
    }
  };

  const apiUrl = `${window.location.origin}/api/memories.php`;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center px-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-labelledby="api-tokens-title"
        className="w-full max-w-lg bg-white rounded-xl shadow-2xl p-5 max-h-[85vh] overflow-y-auto"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h2 id="api-tokens-title" className="text-lg font-semibold text-gray-800">
              API Tokens
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Give tools like Claude read-only or read &amp; write access via <code>Authorization: Bearer</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-2xl leading-none text-gray-400 hover:text-gray-700"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <form onSubmit={(e) => { void handleCreate(e); }} className="flex flex-wrap gap-2 mb-4">
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Token name (e.g. Claude)"
            maxLength={100}
            className="flex-1 min-w-[140px] py-2 px-3 text-sm border border-gray-200 rounded-lg"
          />
          <select
            aria-label="Token scope"
            value={scope}
            onChange={(event) => setScope(event.target.value as ApiTokenScope)}
            className="py-2 px-2.5 text-sm border border-gray-200 rounded-lg bg-white"
          >
            <option value="read_write">Read &amp; write</option>
            <option value="read">Read-only</option>
          </select>
          <button
            type="submit"
            disabled={creating}
            className="px-3 py-2 text-sm font-semibold text-white bg-indigo-500 hover:bg-indigo-600 disabled:bg-indigo-300 rounded-lg shrink-0"
          >
            {creating ? 'Creating…' : 'Create token'}
          </button>
        </form>

        {createdToken && (
          <div className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm space-y-2">
            <p className="font-medium text-emerald-900">
              Copy this token now — it won&apos;t be shown again:
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 text-xs bg-white border border-emerald-200 rounded px-2 py-1.5 break-all">
                {createdToken.token}
              </code>
              <button
                type="button"
                onClick={() => { void handleCopy(createdToken.token); }}
                className="px-2.5 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-100 hover:bg-emerald-200 rounded-lg shrink-0"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="text-xs text-emerald-800">
              Example: <code>curl -H &quot;Authorization: Bearer {createdToken.token}&quot; &quot;{apiUrl}?q=coffee&amp;tag=notes&quot;</code>
            </p>
          </div>
        )}

        {error && <p className="text-sm text-red-600 mb-3">{error}</p>}

        {loading ? (
          <p className="text-sm text-gray-500">Loading tokens…</p>
        ) : tokens.length === 0 ? (
          <p className="text-sm text-gray-500">No active tokens yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100 border border-gray-200 rounded-lg">
            {tokens.map((token) => (
              <li key={token.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <p className="font-medium text-gray-800 truncate">{token.name}</p>
                    <span
                      className={`text-[11px] font-medium px-1.5 py-0.5 rounded-full shrink-0 ${
                        token.scope === 'read_write'
                          ? 'bg-amber-50 text-amber-800 border border-amber-200'
                          : 'bg-gray-100 text-gray-600 border border-gray-200'
                      }`}
                    >
                      {token.scope === 'read_write' ? 'Read & write' : 'Read-only'}
                    </span>
                  </div>
                  <p className="text-xs text-gray-400">
                    <code>{token.tokenPrefix}…</code> · Last used: {formatTimestamp(token.lastUsedAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => { void handleRevoke(token); }}
                  className="px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 rounded-lg shrink-0"
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
