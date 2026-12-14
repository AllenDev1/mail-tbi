package push

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	mailCap = "urn:ietf:params:jmap:mail"
	// Mail older than this when first seen is not announced: a mailbox import
	// or a catch-up after a long outage must not flood the phone.
	freshFor = 15 * time.Minute
	// Stalwart pings every streamPing; silence for streamDead means the
	// connection is gone even if TCP has not noticed.
	streamPing = 60
	streamDead = 3 * time.Minute
)

// email is the part of a JMAP Email the watcher reads.
type email struct {
	ID         string          `json:"id"`
	ThreadID   string          `json:"threadId"`
	MailboxIDs map[string]bool `json:"mailboxIds"`
	Keywords   map[string]bool `json:"keywords"`
	From       []struct {
		Name  string `json:"name"`
		Email string `json:"email"`
	} `json:"from"`
	Subject    string    `json:"subject"`
	ReceivedAt time.Time `json:"receivedAt"`
}

func (e email) senderName() string {
	if len(e.From) == 0 {
		return ""
	}
	if n := strings.TrimSpace(e.From[0].Name); n != "" {
		return n
	}
	return e.From[0].Email
}

// announce picks the messages worth a notification: new in the inbox, unread,
// not a draft and recent.
func announce(emails []email, inboxID string, now time.Time) []email {
	var out []email
	for _, e := range emails {
		if !e.MailboxIDs[inboxID] || e.Keywords["$seen"] || e.Keywords["$draft"] {
			continue
		}
		if now.Sub(e.ReceivedAt) > freshFor {
			continue
		}
		out = append(out, e)
	}
	return out
}

// watcher follows one account's mail.
type watcher struct {
	svc    *Service
	login  string
	client *http.Client // JMAP calls
	stream *http.Client // the EventSource: no overall timeout

	accountID string
	apiURL    string
	eventURL  string
	inboxID   string
	state     string // Email state already looked at; kept across reconnects
}

// watch runs a watcher until ctx ends, reconnecting with growing pauses.
func (s *Service) watch(ctx context.Context, login string) {
	w := &watcher{
		svc: s, login: login,
		client: &http.Client{Timeout: 20 * time.Second},
		stream: &http.Client{},
	}
	pause := 2 * time.Second
	for {
		started := time.Now()
		err := w.run(ctx)
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) > 2*time.Minute {
			pause = 2 * time.Second
		}
		slog.Warn("push: mail watch interrupted", "login", login, "err", err, "retry", pause)
		select {
		case <-ctx.Done():
			return
		case <-time.After(pause):
		}
		pause = min(pause*2, 5*time.Minute)
	}
}

func (w *watcher) run(ctx context.Context) error {
	if err := w.openSession(ctx); err != nil {
		return err
	}
	if w.state == "" {
		if err := w.baseline(ctx); err != nil {
			return err
		}
	} else if err := w.check(ctx); err != nil { // mail that came while disconnected
		return err
	}
	return w.listen(ctx)
}

var absoluteJMAP = regexp.MustCompile(`^https?://[^/]+`)

// openSession reads the account id and endpoints from Stalwart's JMAP session.
func (w *watcher) openSession(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, w.svc.st.Base()+"/jmap/session", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", w.svc.st.ImpersonationAuth(w.login))
	resp, err := w.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("jmap session: HTTP %d", resp.StatusCode)
	}
	var s struct {
		APIURL          string            `json:"apiUrl"`
		EventSourceURL  string            `json:"eventSourceUrl"`
		PrimaryAccounts map[string]string `json:"primaryAccounts"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&s); err != nil {
		return err
	}
	w.accountID = s.PrimaryAccounts[mailCap]
	if w.accountID == "" || s.APIURL == "" || s.EventSourceURL == "" {
		return errors.New("jmap session lacks a mail account or endpoints")
	}
	// Stalwart names its public host; the API reaches it on the internal network.
	base := w.svc.st.Base()
	w.apiURL = absoluteJMAP.ReplaceAllLiteralString(s.APIURL, base)
	w.eventURL = strings.NewReplacer("{types}", "Email", "{closeafter}", "no", "{ping}", fmt.Sprint(streamPing)).
		Replace(absoluteJMAP.ReplaceAllLiteralString(s.EventSourceURL, base))
	return nil
}

// methodError is a JMAP method-level error such as cannotCalculateChanges.
type methodError struct{ Type string }

func (e methodError) Error() string { return "jmap error: " + e.Type }

// call runs JMAP method calls as the account and returns each call's arguments by call id.
func (w *watcher) call(ctx context.Context, calls ...[]any) (map[string]json.RawMessage, error) {
	body, err := json.Marshal(map[string]any{
		"using":       []string{"urn:ietf:params:jmap:core", mailCap},
		"methodCalls": calls,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.apiURL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", w.svc.st.ImpersonationAuth(w.login))
	req.Header.Set("Content-Type", "application/json")
	resp, err := w.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("jmap: HTTP %d", resp.StatusCode)
	}
	var r struct {
		MethodResponses [][3]json.RawMessage `json:"methodResponses"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(&r); err != nil {
		return nil, err
	}
	out := map[string]json.RawMessage{}
	for _, m := range r.MethodResponses {
		var name, id string
		_ = json.Unmarshal(m[0], &name)
		_ = json.Unmarshal(m[2], &id)
		if name == "error" {
			var e methodError
			_ = json.Unmarshal(m[1], &e)
			return nil, e
		}
		out[id] = m[1]
	}
	return out, nil
}

// baseline records the current state: mail already there is not announced.
func (w *watcher) baseline(ctx context.Context) error {
	r, err := w.call(ctx,
		[]any{"Email/get", map[string]any{"accountId": w.accountID, "ids": []string{}}, "s"},
		[]any{"Mailbox/query", map[string]any{"accountId": w.accountID, "filter": map[string]string{"role": "inbox"}}, "m"},
	)
	if err != nil {
		return err
	}
	var st struct {
		State string `json:"state"`
	}
	var mq struct {
		IDs []string `json:"ids"`
	}
	if err := json.Unmarshal(r["s"], &st); err != nil {
		return err
	}
	if err := json.Unmarshal(r["m"], &mq); err != nil {
		return err
	}
	if len(mq.IDs) == 0 {
		return errors.New("account has no inbox")
	}
	w.state, w.inboxID = st.State, mq.IDs[0]
	return nil
}

// check announces what arrived since the last state.
func (w *watcher) check(ctx context.Context) error {
	var created []string
	for range 5 { // up to 1,000 changes; anything beyond that is an import, not news
		r, err := w.call(ctx, []any{"Email/changes", map[string]any{
			"accountId": w.accountID, "sinceState": w.state, "maxChanges": 200,
		}, "c"})
		var me methodError
		if errors.As(err, &me) && me.Type == "cannotCalculateChanges" {
			return w.baseline(ctx)
		}
		if err != nil {
			return err
		}
		var ch struct {
			NewState       string   `json:"newState"`
			HasMoreChanges bool     `json:"hasMoreChanges"`
			Created        []string `json:"created"`
		}
		if err := json.Unmarshal(r["c"], &ch); err != nil {
			return err
		}
		created = append(created, ch.Created...)
		w.state = ch.NewState
		if !ch.HasMoreChanges {
			break
		}
	}
	if len(created) == 0 {
		return nil
	}
	if len(created) > 50 {
		created = created[len(created)-50:]
	}
	r, err := w.call(ctx, []any{"Email/get", map[string]any{
		"accountId":  w.accountID,
		"ids":        created,
		"properties": []string{"threadId", "mailboxIds", "keywords", "from", "subject", "receivedAt"},
	}, "g"})
	if err != nil {
		return err
	}
	var got struct {
		List []email `json:"list"`
	}
	if err := json.Unmarshal(r["g"], &got); err != nil {
		return err
	}
	if ns := compose(w.svc.preview, announce(got.List, w.inboxID, time.Now())); len(ns) > 0 {
		w.svc.deliver(ctx, w.login, ns)
	}
	return nil
}

// listen follows the push stream and checks for mail on each Email change.
func (w *watcher) listen(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, w.eventURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", w.svc.st.ImpersonationAuth(w.login))
	req.Header.Set("Accept", "text/event-stream")
	resp, err := w.stream.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("eventsource: HTTP %d", resp.StatusCode)
	}

	// Silence for too long ends the connection, and run reconnects.
	var mu sync.Mutex
	dead := time.AfterFunc(streamDead, cancel)
	defer dead.Stop()
	alive := func() { mu.Lock(); dead.Reset(streamDead); mu.Unlock() }

	return readEvents(resp.Body, alive, func(data []byte) error {
		var sc struct {
			Changed map[string]map[string]string `json:"changed"`
		}
		if json.Unmarshal(data, &sc) != nil {
			return nil // a ping or something unknown
		}
		if st, ok := sc.Changed[w.accountID]["Email"]; ok && st != w.state {
			return w.check(ctx)
		}
		return nil
	})
}

// readEvents parses a Server-Sent Events stream, calling onData with each
// event's data and alive after every line received.
func readEvents(r io.Reader, alive func(), onData func([]byte) error) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	var data bytes.Buffer
	for sc.Scan() {
		alive()
		line := sc.Bytes()
		switch {
		case len(line) == 0:
			if data.Len() > 0 {
				if err := onData(bytes.Clone(data.Bytes())); err != nil {
					return err
				}
				data.Reset()
			}
		case bytes.HasPrefix(line, []byte("data:")):
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.Write(bytes.TrimPrefix(bytes.TrimPrefix(line, []byte("data:")), []byte(" ")))
		}
	}
	if err := sc.Err(); err != nil {
		return err
	}
	return io.ErrUnexpectedEOF
}
