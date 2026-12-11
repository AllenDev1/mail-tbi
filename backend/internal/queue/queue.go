// Package queue is a small durable job queue on PostgreSQL.
//
// Workers claim jobs with FOR UPDATE SKIP LOCKED, so several API replicas can
// share one table safely; LISTEN/NOTIFY wakes an idle worker as soon as a job
// is enqueued. This replaces Redis + BullMQ and costs no extra memory.
package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Handler func(ctx context.Context, payload json.RawMessage) error

type Recurring struct {
	Kind  string
	Every time.Duration
}

type Queue struct {
	db       *pgxpool.Pool
	handlers map[string]Handler
	worker   string
}

func New(db *pgxpool.Pool) *Queue {
	host, _ := os.Hostname()
	return &Queue{db: db, handlers: map[string]Handler{}, worker: fmt.Sprintf("%s-%d", host, os.Getpid())}
}

func (q *Queue) Handle(kind string, h Handler) { q.handlers[kind] = h }

type EnqueueOpts struct {
	RunAt       time.Time
	MaxAttempts int
	DedupeKey   string // while a job with this key is queued or running, further enqueues are no-ops
}

func (q *Queue) Enqueue(ctx context.Context, kind string, payload any, o EnqueueOpts) error {
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	if o.RunAt.IsZero() {
		o.RunAt = time.Now()
	}
	if o.MaxAttempts == 0 {
		o.MaxAttempts = 5
	}
	var dedupe *string
	if o.DedupeKey != "" {
		dedupe = &o.DedupeKey
	}
	_, err = q.db.Exec(ctx, `INSERT INTO jobs (kind, payload, run_at, max_attempts, dedupe_key)
		VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, kind, b, o.RunAt, o.MaxAttempts, dedupe)
	if err != nil {
		return err
	}
	_, _ = q.db.Exec(ctx, `SELECT pg_notify('jobs', $1)`, kind)
	return nil
}

// Run processes jobs until ctx is cancelled. Recurring jobs are re-enqueued
// (deduplicated) on their interval.
func (q *Queue) Run(ctx context.Context, recurring []Recurring) {
	q.recoverStale(ctx)
	wake := make(chan struct{}, 1)
	go q.listen(ctx, wake)
	for _, r := range recurring {
		go q.schedule(ctx, r)
	}
	go q.prune(ctx)

	for {
		for q.runOne(ctx) {
			// drain everything that is ready
		}
		select {
		case <-ctx.Done():
			return
		case <-wake:
		case <-time.After(15 * time.Second):
		}
	}
}

func (q *Queue) runOne(ctx context.Context) bool {
	if ctx.Err() != nil {
		return false
	}
	var (
		id                    int64
		kind                  string
		payload               json.RawMessage
		attempts, maxAttempts int
	)
	err := q.db.QueryRow(ctx, `UPDATE jobs SET status='running', attempts=attempts+1, locked_by=$1, locked_at=now()
		WHERE id = (SELECT id FROM jobs WHERE status='queued' AND run_at <= now()
		            ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 1)
		RETURNING id, kind, payload, attempts, max_attempts`, q.worker).
		Scan(&id, &kind, &payload, &attempts, &maxAttempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return false
	}
	if err != nil {
		if ctx.Err() == nil {
			slog.Error("queue claim", "err", err)
		}
		return false
	}

	h, ok := q.handlers[kind]
	if !ok {
		err = fmt.Errorf("no handler for %q", kind)
	} else {
		jctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		err = safeRun(jctx, h, payload)
		cancel()
	}

	if err == nil {
		_, _ = q.db.Exec(ctx, `UPDATE jobs SET status='done', finished_at=now(), last_error=NULL WHERE id=$1`, id)
		return true
	}
	slog.Warn("job failed", "id", id, "kind", kind, "attempt", attempts, "err", err)
	if attempts >= maxAttempts {
		_, _ = q.db.Exec(ctx, `UPDATE jobs SET status='failed', finished_at=now(), last_error=$2 WHERE id=$1`, id, err.Error())
	} else {
		backoff := time.Duration(math.Pow(2, float64(attempts))) * 30 * time.Second
		_, _ = q.db.Exec(ctx, `UPDATE jobs SET status='queued', run_at=now()+make_interval(secs => $2), last_error=$3,
			locked_by=NULL, locked_at=NULL WHERE id=$1`, id, backoff.Seconds(), err.Error())
	}
	return true
}

func safeRun(ctx context.Context, h Handler, p json.RawMessage) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic: %v", r)
		}
	}()
	return h(ctx, p)
}

// recoverStale re-queues jobs left "running" by a crashed process.
func (q *Queue) recoverStale(ctx context.Context) {
	_, err := q.db.Exec(ctx, `UPDATE jobs SET status='queued', locked_by=NULL, locked_at=NULL
		WHERE status='running' AND locked_at < now() - interval '15 minutes'`)
	if err != nil {
		slog.Error("queue recover", "err", err)
	}
}

func (q *Queue) listen(ctx context.Context, wake chan<- struct{}) {
	for ctx.Err() == nil {
		conn, err := q.db.Acquire(ctx)
		if err != nil {
			time.Sleep(5 * time.Second)
			continue
		}
		if _, err := conn.Exec(ctx, "LISTEN jobs"); err == nil {
			for {
				var n *pgconn.Notification
				n, err = conn.Conn().WaitForNotification(ctx)
				if err != nil || n == nil {
					break
				}
				select {
				case wake <- struct{}{}:
				default:
				}
			}
		}
		conn.Release()
		time.Sleep(time.Second)
	}
}

func (q *Queue) schedule(ctx context.Context, r Recurring) {
	t := time.NewTicker(r.Every)
	defer t.Stop()
	for {
		if err := q.Enqueue(ctx, r.Kind, struct{}{}, EnqueueOpts{DedupeKey: "recurring:" + r.Kind, MaxAttempts: 3}); err != nil && ctx.Err() == nil {
			slog.Error("schedule", "kind", r.Kind, "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// prune keeps the jobs table small: finished jobs are kept 14 days.
func (q *Queue) prune(ctx context.Context) {
	for {
		_, _ = q.db.Exec(ctx, `DELETE FROM jobs WHERE status IN ('done','failed') AND finished_at < now() - interval '14 days'`)
		select {
		case <-ctx.Done():
			return
		case <-time.After(6 * time.Hour):
		}
	}
}

type Stats struct {
	Queued  int `json:"queued"`
	Running int `json:"running"`
	Failed  int `json:"failed"`
	Done24h int `json:"done24h"`
}

func (q *Queue) Stats(ctx context.Context) (Stats, error) {
	var s Stats
	err := q.db.QueryRow(ctx, `SELECT
		count(*) FILTER (WHERE status='queued'),
		count(*) FILTER (WHERE status='running'),
		count(*) FILTER (WHERE status='failed'),
		count(*) FILTER (WHERE status='done' AND finished_at > now() - interval '24 hours')
		FROM jobs`).Scan(&s.Queued, &s.Running, &s.Failed, &s.Done24h)
	return s, err
}
