import { useCallback, useEffect, useRef, useState, type FormEvent, type JSX } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../../api';
import {
  PRACTICE_ROOM_MAX_MESSAGES,
  type PracticeRoomApproval,
  type PracticeRoomApprovalAction,
  type PracticeRoomMessage,
  type PracticeRoomState,
} from '../../types';
import { PageLayout } from '../../ui/PageLayout';
import {
  formatApprovalStatus,
  generateRoomId,
  validateDisplayName,
  validateRoomMessage,
  validateRoomSetup,
} from './collab';

const POLL_INTERVAL_MS = 1000;

function extractError(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const record = data as Record<string, unknown>;
  return typeof record.error === 'string' && record.error.length > 0 ? record.error : null;
}

function isRoomApproval(data: unknown): data is PracticeRoomApproval {
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return (
    (record.state === 'idle' || record.state === 'pending' || record.state === 'approved') &&
    (record.requester === null || typeof record.requester === 'string') &&
    (record.approver === null || typeof record.approver === 'string') &&
    typeof record.canApprove === 'boolean'
  );
}

function isRoomMessage(data: unknown): data is PracticeRoomMessage {
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return (
    typeof record.id === 'number' &&
    typeof record.author === 'string' &&
    typeof record.text === 'string' &&
    typeof record.createdAt === 'number'
  );
}

function isRoomState(data: unknown): data is PracticeRoomState {
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return (
    typeof record.roomId === 'string' &&
    isRoomApproval(record.approval) &&
    Array.isArray(record.messages) &&
    record.messages.every(isRoomMessage)
  );
}

function appendRoomMessage(messages: PracticeRoomMessage[], created: PracticeRoomMessage): PracticeRoomMessage[] {
  if (messages.some((item) => item.id === created.id)) return messages;
  return [...messages, created].slice(-PRACTICE_ROOM_MAX_MESSAGES);
}

export function CollabPage(): JSX.Element {
  const [searchParams] = useSearchParams();
  const [roomIdInput, setRoomIdInput] = useState(() => searchParams.get('room') ?? '');
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [joinedRoomId, setJoinedRoomId] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<PracticeRoomState | null>(null);
  const [messageInput, setMessageInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const joinedRoomIdRef = useRef<string | null>(null);
  const versionRef = useRef(0);
  const pollAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      busyRef.current = false;
      versionRef.current += 1;
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
    };
  }, []);

  const setActionBusy = useCallback((next: boolean): void => {
    busyRef.current = next;
    setBusy(next);
  }, []);

  const fetchLatestRoom = useCallback(async (roomId: string, fallbackError: string): Promise<PracticeRoomState | null> => {
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    const targetVersion = ++versionRef.current;
    const response = await api.practice.rooms.get(roomId).catch(() => null);
    if (!mountedRef.current || targetVersion !== versionRef.current) return null;
    if (response && response.status === 200 && !response.invalidJson && isRoomState(response.data)) {
      setRoomState(response.data);
      return response.data;
    }
    setError(extractError(response?.data) ?? fallbackError);
    return null;
  }, []);

  const syncLatestRoomAfterMutation = useCallback(async (roomId: string): Promise<void> => {
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    const targetVersion = ++versionRef.current;
    const response = await api.practice.rooms.get(roomId).catch(() => null);
    if (!mountedRef.current || targetVersion !== versionRef.current || joinedRoomIdRef.current !== roomId) return;
    if (response && response.status === 200 && !response.invalidJson && isRoomState(response.data)) {
      setRoomState(response.data);
    }
  }, []);

  const pollRoomSilently = useCallback(async (roomId: string): Promise<void> => {
    if (busyRef.current || joinedRoomIdRef.current !== roomId || pollAbortRef.current !== null) return;
    const controller = new AbortController();
    pollAbortRef.current = controller;
    const startVersion = versionRef.current;
    try {
      const response = await api.practice.rooms.get(roomId, controller.signal).catch(() => null);
      if (!response || !mountedRef.current || busyRef.current) return;
      if (joinedRoomIdRef.current !== roomId || startVersion !== versionRef.current) return;
      if (response.status === 200 && !response.invalidJson && isRoomState(response.data)) {
        setRoomState(response.data);
      }
    } finally {
      if (pollAbortRef.current === controller) {
        pollAbortRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    if (!joinedRoomId) return;
    let timer: ReturnType<typeof setInterval> | null = null;

    const startPolling = (): void => {
      if (timer !== null || document.visibilityState === 'hidden') return;
      timer = setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        void pollRoomSilently(joinedRoomId);
      }, POLL_INTERVAL_MS);
    };

    const stopPolling = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        stopPolling();
        pollAbortRef.current?.abort();
        pollAbortRef.current = null;
      } else {
        void pollRoomSilently(joinedRoomId);
        startPolling();
      }
    };

    startPolling();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
    };
  }, [joinedRoomId, pollRoomSilently]);

  function handleGenerateRoom(): void {
    setRoomIdInput(generateRoomId());
    setError(null);
  }

  async function handleJoinRoom(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busyRef.current) return;
    const validated = validateRoomSetup(roomIdInput, displayNameInput);
    if (!validated.ok) {
      setError(validated.error);
      return;
    }

    setError(null);
    setActionBusy(true);
    try {
      const previousRoomId = joinedRoomIdRef.current;
      const loaded = await fetchLatestRoom(validated.roomId, 'Could not join room');
      if (!mountedRef.current || !loaded) return;
      joinedRoomIdRef.current = validated.roomId;
      setRoomIdInput(validated.roomId);
      setDisplayNameInput(validated.displayName);
      setJoinedRoomId(validated.roomId);
      if (previousRoomId !== null && previousRoomId !== validated.roomId) {
        setMessageInput('');
      }
    } finally {
      if (mountedRef.current) {
        setActionBusy(false);
      }
    }
  }

  async function handleApproval(action: PracticeRoomApprovalAction): Promise<void> {
    if (!joinedRoomId || busyRef.current) return;
    const validatedName = validateDisplayName(displayNameInput);
    if (!validatedName.ok) {
      setError(validatedName.error);
      return;
    }

    setError(null);
    setActionBusy(true);
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    versionRef.current += 1;

    try {
      const response = await api.practice.rooms.approval(joinedRoomId, action, validatedName.displayName);
      if (!mountedRef.current) return;
      if (response.status === 200 && !response.invalidJson && isRoomApproval(response.data)) {
        const updatedApproval = response.data;
        setRoomState((prev) => (prev ? { ...prev, approval: updatedApproval } : prev));
        await syncLatestRoomAfterMutation(joinedRoomId);
        return;
      }
      setError(extractError(response.data) ?? 'Could not update approval');
    } catch {
      if (!mountedRef.current) return;
      setError('Could not update approval');
    } finally {
      if (mountedRef.current) {
        setActionBusy(false);
      }
    }
  }

  async function handleSendMessage(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!joinedRoomId || busyRef.current) return;
    const submittedInput = messageInput;
    const validated = validateRoomMessage(displayNameInput, submittedInput);
    if (!validated.ok) {
      setError(validated.error);
      return;
    }

    setError(null);
    setActionBusy(true);
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    versionRef.current += 1;

    try {
      const response = await api.practice.rooms.sendMessage(joinedRoomId, validated.author, validated.text);
      if (!mountedRef.current) return;
      if (response.status === 201 && !response.invalidJson && isRoomMessage(response.data)) {
        const created = response.data;
        setMessageInput((current) => (current === submittedInput ? '' : current));
        setRoomState((prev) => (prev ? { ...prev, messages: appendRoomMessage(prev.messages, created) } : prev));
        await syncLatestRoomAfterMutation(joinedRoomId);
        return;
      }
      setError(extractError(response.data) ?? 'Could not send message');
    } catch {
      if (!mountedRef.current) return;
      setError('Could not send message');
    } finally {
      if (mountedRef.current) {
        setActionBusy(false);
      }
    }
  }

  async function handleRefreshRoom(): Promise<void> {
    if (!joinedRoomId || busyRef.current) return;
    setError(null);
    setActionBusy(true);
    try {
      await fetchLatestRoom(joinedRoomId, 'Could not load room');
    } finally {
      if (mountedRef.current) {
        setActionBusy(false);
      }
    }
  }

  return (
    <PageLayout
      title="Shared room"
      intro="複数の独立したブラウザセッションで同じ Room ID に参加し、リアルタイムのチャットと別セッション間での承認ハンドオフを練習するページです。"
      size="medium"
    >
      <section aria-labelledby="room-setup-title" className="card" data-testid="room-setup">
        <h2 id="room-setup-title">Room setup</h2>
        <form className="stack stack-wide" noValidate onSubmit={(event) => void handleJoinRoom(event)}>
          <div className="field">
            <label htmlFor="room-id-input">Room ID</label>
            <input
              id="room-id-input"
              name="roomId"
              type="text"
              autoComplete="off"
              data-testid="room-id-input"
              value={roomIdInput}
              onChange={(event) => setRoomIdInput(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="display-name-input">Display name</label>
            <input
              id="display-name-input"
              name="displayName"
              type="text"
              autoComplete="off"
              data-testid="display-name-input"
              value={displayNameInput}
              onChange={(event) => setDisplayNameInput(event.target.value)}
            />
          </div>
          <div className="row">
            <button type="submit" className="btn-primary" data-testid="join-room" disabled={busy}>
              Join room
            </button>
            <button type="button" data-testid="generate-room" disabled={busy} onClick={handleGenerateRoom}>
              Generate room
            </button>
          </div>
        </form>
      </section>

      <div data-testid="collab-error">
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : null}
      </div>

      {joinedRoomId !== null && roomState !== null ? (
        <>
          <section aria-labelledby="approval-handoff-title" className="card" data-testid="approval-region">
            <h2 id="approval-handoff-title">Approval handoff</h2>
            <p className="muted">
              承認申請は別のセッションからのみ承認できます。同一セッションで表示名を変えても自己承認はできません。
            </p>
            <div className="row">
              <button
                type="button"
                className="btn-primary"
                data-testid="request-approval"
                disabled={busy}
                onClick={() => void handleApproval('request')}
              >
                Request approval
              </button>
              <button
                type="button"
                data-testid="approve-request"
                disabled={busy}
                onClick={() => void handleApproval('approve')}
              >
                Approve request
              </button>
            </div>
            <p role="status" aria-label="Approval status" className="result" data-testid="approval-status">
              {formatApprovalStatus(roomState.approval)}
            </p>
          </section>

          <section aria-labelledby="room-chat-title" className="card" data-testid="room-chat-region">
            <h2 id="room-chat-title">Room chat</h2>
            <form className="stack stack-wide" noValidate onSubmit={(event) => void handleSendMessage(event)}>
              <div className="field">
                <label htmlFor="room-message-input">Message</label>
                <input
                  id="room-message-input"
                  name="message"
                  type="text"
                  autoComplete="off"
                  data-testid="room-message-input"
                  value={messageInput}
                  onChange={(event) => setMessageInput(event.target.value)}
                />
              </div>
              <div className="row">
                <button type="submit" className="btn-primary" data-testid="send-room-message" disabled={busy}>
                  Send message
                </button>
                <button type="button" data-testid="refresh-room" disabled={busy} onClick={() => void handleRefreshRoom()}>
                  Refresh room
                </button>
              </div>
            </form>
            <ul aria-label="Messages" className="todo-list" data-testid="room-messages">
              {roomState.messages.map((item) => (
                <li key={item.id}>{`${item.author}: ${item.text}`}</li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
    </PageLayout>
  );
}
