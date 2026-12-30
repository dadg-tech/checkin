package outbound

import (
	"io"
	"mime/multipart"
	"net/textproto"
)

func AudioExtension(contentType string) string {
	switch contentType {
	case "audio/mpeg":
		return ".mp3"
	case "audio/wav", "audio/x-wav":
		return ".wav"
	case "audio/flac", "audio/x-flac":
		return ".flac"
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		return ".m4a"
	case "audio/webm":
		return ".webm"
	case "audio/ogg", "application/ogg":
		return ".ogg"
	default:
		return ""
	}
}

func CreateAudioPart(writer *multipart.Writer, filename, contentType string) (io.Writer, error) {
	return writer.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": []string{multipart.FileContentDisposition("file", filename)},
		"Content-Type":        []string{contentType},
	})
}
