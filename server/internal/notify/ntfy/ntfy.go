package ntfy

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"checkin/server/internal/outbound"
)

var (
	ErrInvalid   = errors.New("invalid ntfy server, topic or token")
	ErrRejected  = errors.New("ntfy rejected the notification")
	ErrUncertain = errors.New("ntfy delivery could not be confirmed")
	topicPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

func Validate(serverURL, topic string) (*url.URL, error) {
	if strings.TrimSpace(serverURL) == "" {
		serverURL = "https://ntfy.sh"
	}
	u, err := outbound.ValidatePublicHTTPSURL(serverURL)
	if err != nil || u.RawQuery != "" || u.ForceQuery || !topicPattern.MatchString(topic) {
		return nil, ErrInvalid
	}
	return u, nil
}

func ValidToken(token string) bool {
	return len(token) <= 512 && strings.IndexFunc(token, func(r rune) bool { return r < 33 || r > 126 }) < 0
}

type Sender struct{ client *http.Client }

func New(client *http.Client) *Sender {
	if client == nil {
		client = outbound.NewSafeClient(nil)
	}
	return &Sender{client: client}
}

func (s *Sender) Send(ctx context.Context, serverURL, topic, token, title, body, link string, silent bool) error {
	u, err := Validate(serverURL, topic)
	if err != nil || !ValidToken(token) {
		return ErrInvalid
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.JoinPath(topic).String(), strings.NewReader(body))
	if err != nil {
		return ErrInvalid
	}
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	req.Header.Set("Title", mime.BEncoding.Encode("UTF-8", title))
	req.Header.Set("Tags", "car")
	req.Header.Set("Priority", "default")
	if !silent {
		req.Header.Set("Priority", "high")
	}
	if link != "" {
		req.Header.Set("Click", link)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	response, err := s.client.Do(req)
	if err != nil {
		if errors.Is(err, outbound.ErrBlockedAddress) || errors.Is(err, outbound.ErrUnsafeRedirect) {
			return ErrRejected
		}
		return ErrUncertain
	}
	defer response.Body.Close()
	switch status := response.StatusCode; {
	case status >= 200 && status < 300:
		return nil
	case status >= 400 && status < 500:
		return fmt.Errorf("%w (HTTP %d)", ErrRejected, status)
	default:
		return fmt.Errorf("%w (HTTP %d)", ErrUncertain, status)
	}
}
