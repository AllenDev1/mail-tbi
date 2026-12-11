package jmap

import "testing"

func TestCheckRequest(t *testing.T) {
	ok := `{"using":["urn:ietf:params:jmap:core","urn:ietf:params:jmap:mail"],"methodCalls":[["Email/query",{},"0"],["Email/get",{"#ids":{}},"1"]]}`
	if msg := checkRequest([]byte(ok)); msg != "" {
		t.Fatalf("standard mail request refused: %s", msg)
	}
	for name, body := range map[string]string{
		"management capability": `{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":[["Email/get",{},"0"]]}`,
		"x: method":             `{"using":["urn:ietf:params:jmap:core"],"methodCalls":[["x:Account/set",{},"0"]]}`,
		"method without type":   `{"using":["urn:ietf:params:jmap:core"],"methodCalls":[["echo",{},"0"]]}`,
		"not JSON":              `using=x`,
		"empty call":            `{"using":[],"methodCalls":[[]]}`,
	} {
		if checkRequest([]byte(body)) == "" {
			t.Errorf("%s must be refused", name)
		}
	}
}
