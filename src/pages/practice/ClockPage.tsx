import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { PageLayout } from '../../ui/PageLayout';
import {
  COUNTDOWN_DURATION_SECONDS,
  COUNTDOWN_STEP_MS,
  HEARTBEAT_INTERVAL_MS,
  formatCountdownStatus,
  formatServiceWindow,
  formatUtcTimestamp,
  remainingCountdownSeconds,
} from './clock';

export function ClockPage(): JSX.Element {
  const [checkedAt, setCheckedAt] = useState(() => Date.now());
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [ticks, setTicks] = useState(0);

  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearCountdownTimer = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  const startHeartbeatTimer = useCallback(() => {
    if (heartbeatTimerRef.current !== null) {
      clearInterval(heartbeatTimerRef.current);
    }
    heartbeatTimerRef.current = setInterval(() => {
      setTicks((current) => current + 1);
    }, HEARTBEAT_INTERVAL_MS);
  }, []);

  useEffect(() => {
    startHeartbeatTimer();
    return () => {
      clearCountdownTimer();
      if (heartbeatTimerRef.current !== null) {
        clearInterval(heartbeatTimerRef.current);
        heartbeatTimerRef.current = null;
      }
    };
  }, [clearCountdownTimer, startHeartbeatTimer]);

  function handleCheckTime(): void {
    setCheckedAt(Date.now());
  }

  function handleStartCountdown(): void {
    clearCountdownTimer();
    const deadlineMs = performance.now() + COUNTDOWN_DURATION_SECONDS * COUNTDOWN_STEP_MS;
    setRemainingSeconds(COUNTDOWN_DURATION_SECONDS);
    countdownTimerRef.current = setInterval(() => {
      const next = remainingCountdownSeconds(deadlineMs, performance.now());
      setRemainingSeconds(next);
      if (next <= 0) {
        clearCountdownTimer();
      }
    }, COUNTDOWN_STEP_MS);
  }

  function handleResetTicks(): void {
    setTicks(0);
    startHeartbeatTimer();
  }

  return (
    <PageLayout
      title="Clock & timers"
      intro="時刻固定・タイマー早送り・一時停止と再開をクライアント完結で練習するページです。各領域は名前付き region と個別の status で分かれており、リロードすると初期状態に戻ります。"
      size="medium"
    >
      <div className="grid-2 grid-2-stretch">
        <section aria-labelledby="business-hours-title" className="card" data-testid="business-hours-region">
          <h2 id="business-hours-title">Business hours</h2>
          <p className="muted">
            現在の UTC 時刻（Date.now()）を表示し、09:00〜17:59 UTC を営業時間内と判定します。
          </p>
          <div className="row">
            <button type="button" className="btn-primary" data-testid="check-time" onClick={handleCheckTime}>
              Check time
            </button>
          </div>
          <p role="status" aria-label="Current time" className="result" data-testid="current-time">
            {formatUtcTimestamp(checkedAt)}
          </p>
          <p role="status" aria-label="Service window" className="result" data-testid="service-window">
            {formatServiceWindow(checkedAt)}
          </p>
        </section>

        <section aria-labelledby="token-countdown-title" className="card" data-testid="countdown-region">
          <h2 id="token-countdown-title">Token countdown</h2>
          <p className="muted">
            開始から 60 秒間、1 秒刻みで残り時間を更新し、0 秒に達すると期限切れになります。
          </p>
          <div className="row">
            <button type="button" className="btn-primary" data-testid="start-countdown" onClick={handleStartCountdown}>
              Start 60s countdown
            </button>
          </div>
          <p role="status" aria-label="Countdown status" className="result" data-testid="countdown-status">
            {formatCountdownStatus(remainingSeconds)}
          </p>
        </section>
      </div>

      <section aria-labelledby="heartbeat-ticker-title" className="card" data-testid="ticker-region">
        <h2 id="heartbeat-ticker-title">Heartbeat ticker</h2>
        <p className="muted">
          500ms ごとにカウントを加算します。リセットすると 0 に戻り、次の 500ms から再び加算されます。
        </p>
        <div className="row">
          <button type="button" data-testid="reset-ticks" onClick={handleResetTicks}>
            Reset ticks
          </button>
        </div>
        <p role="status" aria-live="off" aria-label="Heartbeat count" className="result" data-testid="heartbeat-count">
          {`Ticks: ${ticks}`}
        </p>
      </section>
    </PageLayout>
  );
}
