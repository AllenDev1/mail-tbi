// Package cloudflare is a minimal client for the Cloudflare DNS API (v4):
// list zones, list/create/update/delete DNS records. Nothing else.
//
// The token needs "Zone: Read" and "DNS: Edit" on all zones of the account, so
// domains added to Cloudflare later are covered without a new token.
package cloudflare

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const DefaultBaseURL = "https://api.cloudflare.com/client/v4"

// Comment is attached to every record this server creates or changes, so
// they are recognizable in the Cloudflare dashboard.
const Comment = "Managed by TBI Mail"

type Client struct {
	base  string
	token string
	http  *http.Client
}

func New(baseURL, token string) *Client {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	return &Client{base: strings.TrimRight(baseURL, "/"), token: token, http: &http.Client{Timeout: 20 * time.Second}}
}

type Zone struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Status string `json:"status"` // active | pending | ...
}

// SRVData is the structured content of an SRV record.
type SRVData struct {
	Priority int    `json:"priority"`
	Weight   int    `json:"weight"`
	Port     int    `json:"port"`
	Target   string `json:"target"`
}

type Record struct {
	ID       string   `json:"id,omitempty"`
	Type     string   `json:"type"`
	Name     string   `json:"name"`
	Content  string   `json:"content,omitempty"`
	Priority *int     `json:"priority,omitempty"` // MX
	Data     *SRVData `json:"data,omitempty"`     // SRV
	TTL      int      `json:"ttl,omitempty"`      // 1 = automatic
	Proxied  *bool    `json:"proxied,omitempty"`
	Comment  string   `json:"comment,omitempty"`
}

// APIError is a failed Cloudflare call, with Cloudflare's own messages.
type APIError struct {
	Status   int
	Messages []string
}

func (e *APIError) Error() string {
	if len(e.Messages) == 0 {
		return fmt.Sprintf("cloudflare: HTTP %d", e.Status)
	}
	return "cloudflare: " + strings.Join(e.Messages, "; ")
}

type envelope struct {
	Success bool            `json:"success"`
	Errors  []cfMessage     `json:"errors"`
	Result  json.RawMessage `json:"result"`
	Info    *struct {
		Page       int `json:"page"`
		TotalPages int `json:"total_pages"`
	} `json:"result_info"`
}

type cfMessage struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func (c *Client) do(ctx context.Context, method, path string, query url.Values, body any) (*envelope, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rd = bytes.NewReader(b)
	}
	u := c.base + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("cloudflare: %w", err)
	}
	defer res.Body.Close()
	var env envelope
	if err := json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(&env); err != nil {
		return nil, &APIError{Status: res.StatusCode, Messages: []string{"unreadable response"}}
	}
	if res.StatusCode >= 300 || !env.Success {
		e := &APIError{Status: res.StatusCode}
		for _, m := range env.Errors {
			e.Messages = append(e.Messages, fmt.Sprintf("%s (code %d)", m.Message, m.Code))
		}
		return nil, e
	}
	return &env, nil
}

// list fetches every page of a list endpoint.
func list[T any](ctx context.Context, c *Client, path string, query url.Values, perPage int) ([]T, error) {
	var out []T
	for page := 1; ; page++ {
		q := url.Values{}
		for k, v := range query {
			q[k] = v
		}
		q.Set("page", fmt.Sprint(page))
		q.Set("per_page", fmt.Sprint(perPage))
		env, err := c.do(ctx, http.MethodGet, path, q, nil)
		if err != nil {
			return nil, err
		}
		var items []T
		if err := json.Unmarshal(env.Result, &items); err != nil {
			return nil, err
		}
		out = append(out, items...)
		if env.Info == nil || page >= env.Info.TotalPages || len(items) == 0 {
			return out, nil
		}
	}
}

// Zones lists every zone the token can see.
func (c *Client) Zones(ctx context.Context) ([]Zone, error) {
	return list[Zone](ctx, c, "/zones", nil, 50)
}

// Records lists every DNS record of a zone.
func (c *Client) Records(ctx context.Context, zoneID string) ([]Record, error) {
	return list[Record](ctx, c, "/zones/"+url.PathEscape(zoneID)+"/dns_records", nil, 500)
}

func (c *Client) CreateRecord(ctx context.Context, zoneID string, r Record) (*Record, error) {
	r.ID = ""
	return c.write(ctx, http.MethodPost, "/zones/"+url.PathEscape(zoneID)+"/dns_records", r)
}

// UpdateRecord replaces the content of an existing record (PATCH keeps fields not sent).
func (c *Client) UpdateRecord(ctx context.Context, zoneID, id string, r Record) (*Record, error) {
	r.ID = ""
	return c.write(ctx, http.MethodPatch, "/zones/"+url.PathEscape(zoneID)+"/dns_records/"+url.PathEscape(id), r)
}

func (c *Client) DeleteRecord(ctx context.Context, zoneID, id string) error {
	_, err := c.do(ctx, http.MethodDelete, "/zones/"+url.PathEscape(zoneID)+"/dns_records/"+url.PathEscape(id), nil, nil)
	return err
}

func (c *Client) write(ctx context.Context, method, path string, r Record) (*Record, error) {
	if r.TTL == 0 {
		r.TTL = 1
	}
	if r.Comment == "" {
		r.Comment = Comment
	}
	env, err := c.do(ctx, method, path, nil, r)
	if err != nil {
		return nil, err
	}
	var out Record
	if err := json.Unmarshal(env.Result, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ZoneFor returns the zone that holds name: the longest zone name that equals
// it or is a parent of it.
func ZoneFor(zones []Zone, name string) *Zone {
	name = strings.TrimSuffix(strings.ToLower(name), ".")
	var best *Zone
	for i := range zones {
		z := strings.ToLower(zones[i].Name)
		if (name == z || strings.HasSuffix(name, "."+z)) && (best == nil || len(z) > len(best.Name)) {
			best = &zones[i]
		}
	}
	return best
}
