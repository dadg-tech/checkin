package emailnotify

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"strconv"
	"strings"
	"time"
)

var (
	ErrInvalid   = errors.New("invalid SMTP configuration or address")
	ErrRejected  = errors.New("SMTP did not accept the message")
	ErrUncertain = errors.New("SMTP delivery could not be confirmed")
)

type Sender interface {
	Send(ctx context.Context, address, title, body string) error
}

type Config struct {
	Host, Port, User, Pass, From, TLSMode string
}

type SMTP struct {
	config Config
}

func Address(raw string) (string, error) {
	if strings.IndexFunc(raw, func(r rune) bool { return r < 0x20 || r == 0x7f }) >= 0 {
		return "", ErrInvalid
	}
	raw = strings.TrimSpace(raw)
	addr, err := mail.ParseAddress(raw)
	if err != nil || addr.Address != raw || len(raw) > 254 {
		return "", ErrInvalid
	}
	return addr.Address, nil
}

func New(config Config) (*SMTP, error) {
	if config.Port == "" {
		config.Port = "587"
	}
	if config.TLSMode == "" {
		config.TLSMode = "starttls"
	}
	port, err := strconv.Atoi(config.Port)
	if err != nil || port < 1 || port > 65535 || config.Host == "" || strings.ContainsAny(config.Host, " /\r\n") {
		return nil, ErrInvalid
	}
	if _, err := Address(config.From); err != nil {
		return nil, err
	}
	switch config.TLSMode {
	case "starttls", "tls":
	case "none":
		if config.User != "" || config.Pass != "" {
			return nil, ErrInvalid
		}
	default:
		return nil, ErrInvalid
	}
	return &SMTP{config: config}, nil
}

func (s *SMTP) Send(ctx context.Context, address, title, body string) error {
	to, err := Address(address)
	if err != nil {
		return err
	}
	cfg := s.config
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	endpoint := net.JoinHostPort(cfg.Host, cfg.Port)
	var dialer net.Dialer
	tlsConfig := &tls.Config{ServerName: cfg.Host, MinVersion: tls.VersionTLS12}
	conn, err := dialer.DialContext(ctx, "tcp", endpoint)
	if err != nil {
		return ErrRejected
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	wire := conn
	if cfg.TLSMode == "tls" {
		wire = tls.Client(conn, tlsConfig)
	}
	client, err := smtp.NewClient(wire, cfg.Host)
	if err != nil {
		return ErrRejected
	}
	defer client.Close()
	if cfg.TLSMode == "starttls" {
		if err := client.StartTLS(tlsConfig); err != nil {
			return ErrRejected
		}
	}
	if cfg.User != "" {
		if err := client.Auth(smtp.PlainAuth("", cfg.User, cfg.Pass, cfg.Host)); err != nil {
			return ErrRejected
		}
	}
	if err := client.Mail(cfg.From); err != nil {
		return ErrRejected
	}
	if err := client.Rcpt(to); err != nil {
		return ErrRejected
	}
	var message bytes.Buffer
	fmt.Fprintf(&message, "From: %s\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n",
		(&mail.Address{Address: cfg.From}).String(), (&mail.Address{Address: to}).String(),
		mime.BEncoding.Encode("UTF-8", strings.NewReplacer("\r", " ", "\n", " ").Replace(title)), time.Now().Format(time.RFC1123Z))
	encoded := quotedprintable.NewWriter(&message)
	if _, err := io.WriteString(encoded, body); err != nil {
		return ErrRejected
	}
	if err := encoded.Close(); err != nil {
		return ErrRejected
	}
	writer, err := client.Data()
	if err != nil {
		return ErrRejected
	}
	if _, err := message.WriteTo(writer); err != nil {
		return ErrUncertain
	}
	if err := writer.Close(); err != nil {
		var reply *textproto.Error
		if errors.As(err, &reply) {
			return ErrRejected
		}
		return ErrUncertain
	}
	return nil
}
