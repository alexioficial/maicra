import { useCallback, useState, type FormEvent } from 'react';
import { Bot, Check, CodeXml, Copy, FileText, KeyRound, Link2, LockKeyhole, Plus, SquareTerminal, Terminal, Trash2, TriangleAlert } from 'lucide-react';
import type { McpCreatedResponse, McpKey, McpKeysResponse, McpPermissions } from '@api/types';
import { api, errorMessage } from '../api';
import { Button, InfoTile, Modal, Spinner, Toggle } from '../components/ui';
import { useApi } from '../hooks';
import { useToast } from '../state/Toast';

const keysUrl = '/api/mcp/keys';
const endpoint = new URL('/mcp', window.location.origin).href;
const permissions = [
  { id: 'console', label: 'Console', icon: SquareTerminal },
  { id: 'logs', label: 'Logs', icon: FileText },
  { id: 'commands', label: 'Commands', icon: Terminal },
] as const;

type Dialog =
  | { kind: 'create' }
  | { kind: 'created'; token: string }
  | { kind: 'commands' | 'revoke'; key: McpKey };

function CopyButton({ text, label }: { text: string; label: string }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied to clipboard');
    } catch {
      toast.error('Select the text and copy it manually.');
    }
  };
  return <Button onClick={() => void copy()}><Copy size={16} />{label}</Button>;
}

function ConnectionGuide() {
  const [client, setClient] = useState('http');
  const codex = client === 'codex';
  const snippet = codex
    ? `codex mcp add maicra --url ${endpoint} --bearer-token-env-var MAICRA_MCP_TOKEN`
    : 'Authorization: Bearer <your-access-key>';

  return (
    <section className="card mcp-guide">
      <div className="card-head">
        <h2 className="card-head-title"><Bot size={22} />Connect your AI</h2>
        <select aria-label="Connection instructions" className="input" value={client} onChange={e => setClient(e.target.value)}>
          <option value="http">Streamable HTTP</option>
          <option value="codex">Codex CLI</option>
        </select>
      </div>
      <div className="card-body stack">
        {codex ? (
          <p>Save your key in the <code>MAICRA_MCP_TOKEN</code> environment variable on the computer running Codex. Run this command once, then restart Codex.</p>
        ) : (
          <p>Add a remote MCP server in your AI client. Choose <strong>Streamable HTTP</strong>, paste the server URL above and enter your key as a <strong>Bearer token</strong>. If the client asks for a custom header, replace the placeholder below with your key.</p>
        )}
        <div className="mcp-code">
          <CodeXml size={19} />
          <code>{snippet}</code>
          <CopyButton label={codex ? 'Copy command' : 'Copy template'} text={snippet} />
        </div>
        <p className="mcp-note">Keep the key out of chat. Reconnect after changing permissions to refresh the tool list.</p>
      </div>
    </section>
  );
}

export function McpPage() {
  const keys = useApi<McpKeysResponse>(keysUrl);
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => {
    if (!busy) setDialog(null);
  }, [busy]);

  const save = async <T extends McpKeysResponse>(action: () => Promise<T>, message?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await action();
      keys.setData({ keys: response.keys });
      if (message) toast.success(message);
      setDialog(null);
      return response;
    } catch (error) {
      toast.error(errorMessage(error));
      keys.reload();
    } finally {
      setBusy(false);
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    const response = await save(() => api.post<McpCreatedResponse>(keysUrl, { name: name.trim() }));
    if (response) setDialog({ kind: 'created', token: response.token });
  };

  const change = (key: McpKey, permission: keyof McpPermissions, enabled: boolean) =>
    save(() => api.put<McpKeysResponse>(`${keysUrl}/${key.id}`, { permission, enabled }), 'Permissions updated');

  const toggle = (key: McpKey, permission: keyof McpPermissions, enabled: boolean) => {
    if (permission === 'commands' && enabled) setDialog({ kind: 'commands', key });
    else void change(key, permission, enabled);
  };

  const disabled = busy || keys.loading;
  return (
    <div className="stack mcp-page">
      <div>
        <h1 className="page-title">MCP</h1>
        <p>Connect an AI assistant to your Minecraft server and choose what it can do.</p>
      </div>

      <InfoTile label="Server URL" icon={<Link2 size={19} />} action={<CopyButton text={endpoint} label="Copy URL" />}>
        <code>{endpoint}</code>
      </InfoTile>

      <section className="card">
        <div className="card-head">
          <h2 className="card-head-title"><KeyRound size={21} />Access keys</h2>
          <Button disabled={disabled || !keys.data} onClick={() => { setName(''); setDialog({ kind: 'create' }); }}>
            <Plus size={17} strokeWidth={3} />Create key
          </Button>
        </div>
        {keys.error && <div className="empty">{keys.error} <Button size="sm" onClick={keys.reload}>Retry</Button></div>}
        {keys.loading && !keys.data && <div className="empty"><Spinner /></div>}
        {keys.data?.keys.length === 0 && <div className="empty">Create a separate key for each assistant. You can revoke a key at any time.</div>}
        {keys.data?.keys.map(key => (
          <div key={key.id} className="mcp-key">
            <div className="mcp-identity">
              <strong>{key.name}</strong>
              <span className="mcp-note">{key.createdAt === null ? 'Managed by MCP_TOKEN_SHA256' : 'Created ' + new Date(key.createdAt).toLocaleDateString('en')}</span>
            </div>
            {permissions.map(({ id, label, icon: Icon }) => (
              <div key={id} className="mcp-permission">
                <span><Icon size={15} />{label}</span>
                <Toggle label={`${label} for ${key.name}`} checked={key.permissions[id]} disabled={disabled}
                  onChange={enabled => toggle(key, id, enabled)} />
              </div>
            ))}
            {key.source === 'environment' ? (
              <span className="mcp-lock" title="Remove MCP_TOKEN_SHA256 from the deployment to revoke this key."><LockKeyhole size={18} /></span>
            ) : (
              <Button size="sm" variant="red" disabled={disabled} aria-label={`Revoke ${key.name}`} title="Revoke key"
                onClick={() => setDialog({ kind: 'revoke', key })}><Trash2 size={17} /></Button>
            )}
          </div>
        ))}
        <div className="mcp-scope">
          <p><Check size={17} />All keys can read server status, selected settings, player records and file listings.</p>
          <p>Enable Console for recent output and command replies, or Logs to search the latest log file. Both can include private chat.</p>
        </div>
      </section>

      <ConnectionGuide />

      {dialog?.kind === 'create' && (
        <Modal title="Create access key" color="var(--main)" onClose={close}>
          <form className="stack" onSubmit={create}>
            <label className="field">
              <span className="field-label">Key name</span>
              <input className="input" required maxLength={48} placeholder="e.g. Alex’s assistant" value={name} autoComplete="off"
                disabled={busy} onChange={event => setName(event.target.value)} />
            </label>
            <p>New keys start with basic read access. You can enable console, logs and commands separately after creation.</p>
            <div className="modal-actions">
              <Button type="submit" busy={busy} disabled={!name.trim()}><KeyRound size={16} />Create key</Button>
              <Button variant="dark" onClick={close} disabled={busy}>Cancel</Button>
            </div>
          </form>
        </Modal>
      )}
      {dialog?.kind === 'created' && (
        <Modal title="Access key created" onClose={close}>
          <p>Copy the key for <strong>{name.trim()}</strong> now. You cannot view it again after closing this window.</p>
          <div className="mcp-code"><code>{dialog.token}</code><CopyButton text={dialog.token} label="Copy key" /></div>
          <p>Use this key as the Bearer token for <code>{endpoint}</code>. Anyone with it can use the permissions you grant.</p>
          <div className="modal-actions"><Button onClick={close}>Done</Button></div>
        </Modal>
      )}
      {dialog?.kind === 'commands' && (
        <Modal title="Allow console commands?" color="var(--warn-dark)" onClose={close}>
          <p><strong>{dialog.key.name}</strong> will have full Minecraft console privileges. Anyone using this key can change worlds, manage players, grant operator access or stop the server.</p>
          <p>Commands wake a sleeping server. Only enable this for an assistant you trust.</p>
          <div className="modal-actions">
            <Button variant="orange" busy={busy} onClick={() => void change(dialog.key, 'commands', true)}>
              <TriangleAlert size={16} />Allow commands
            </Button>
            <Button variant="dark" disabled={busy} onClick={close}>Cancel</Button>
          </div>
        </Modal>
      )}
      {dialog?.kind === 'revoke' && (
        <Modal title="Revoke access key?" color="var(--danger)" onClose={close}>
          <p>Any assistant using <strong>{dialog.key.name}</strong> will immediately lose access. You will need a new key to reconnect.</p>
          <div className="modal-actions">
            <Button variant="red" busy={busy} onClick={() => void save(() => api.del<McpKeysResponse>(`${keysUrl}/${dialog.key.id}`), 'Key revoked')}>
              <Trash2 size={16} />Revoke key
            </Button>
            <Button variant="dark" disabled={busy} onClick={close}>Cancel</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
