package stalwart

import (
	"strings"
)

type DNSRecord struct {
	Name    string `json:"name"`    // without trailing dot
	Type    string `json:"type"`    // MX, TXT, SRV, CNAME, ...
	Content string `json:"content"` // TXT strings joined, other rdata as written
}

// ParseZone reads the BIND-style zone text from a Domain's dnsZoneFile:
//
//	name. IN TXT "v=spf1 mx -all"
//	sel._domainkey.example.com. IN TXT ( "part one"
//	    "part two" )
func ParseZone(zone string) []DNSRecord {
	var out []DNSRecord
	var buf strings.Builder
	depth := 0
	flush := func() {
		line := strings.TrimSpace(buf.String())
		buf.Reset()
		if line == "" || strings.HasPrefix(line, ";") {
			return
		}
		f := strings.Fields(line)
		if len(f) < 4 {
			return
		}
		i := 1
		for i < len(f) && (f[i] == "IN" || isNumber(f[i])) { // optional class and TTL
			i++
		}
		if i >= len(f)-1 {
			return
		}
		rec := DNSRecord{Name: strings.TrimSuffix(f[0], "."), Type: strings.ToUpper(f[i])}
		rdata := strings.TrimSpace(strings.Join(f[i+1:], " "))
		rdata = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(rdata, "("), ")"))
		if rec.Type == "TXT" {
			rec.Content = joinQuoted(rdata)
		} else {
			rec.Content = rdata
		}
		out = append(out, rec)
	}
	for _, line := range strings.Split(zone, "\n") {
		depth += strings.Count(line, "(") - strings.Count(line, ")")
		buf.WriteString(line)
		buf.WriteByte(' ')
		if depth <= 0 {
			depth = 0
			flush()
		}
	}
	flush()
	return out
}

func joinQuoted(s string) string {
	var b strings.Builder
	in := false
	for i := 0; i < len(s); i++ {
		switch {
		case s[i] == '\\' && in && i+1 < len(s):
			i++
			b.WriteByte(s[i])
		case s[i] == '"':
			in = !in
		case in:
			b.WriteByte(s[i])
		}
	}
	return b.String()
}

func isNumber(s string) bool {
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return s != ""
}
