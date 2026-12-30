package readerlanguage

import "testing"

func TestReaderLanguage(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, preference, accept string
		want                     Language
	}{
		{name: "default", want: Russian},
		{name: "unsupported", accept: "fr-CA,fr;q=0.8", want: Russian},
		{name: "wildcard", accept: "*", want: Russian},
		{name: "malformed", accept: "en;q=invalid", want: Russian},
		{name: "regional English", accept: "en-GB,en;q=0.9", want: English},
		{name: "higher priority Russian", accept: "en;q=0.4, ru-RU;q=0.9", want: Russian},
		{name: "fall through unsupported language", accept: "fr-FR, en;q=0.8, ru;q=0.5", want: English},
		{name: "explicit preference", preference: "en", accept: "ru-RU", want: English},
		{name: "unsupported preference", preference: "de", accept: "en-US", want: English},
		{name: "denied language", accept: "en;q=0", want: Russian},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := Resolve(tc.preference, tc.accept); got != tc.want {
				t.Errorf("Resolve(%q, %q) = %q, want %q", tc.preference, tc.accept, got, tc.want)
			}
		})
	}
}
