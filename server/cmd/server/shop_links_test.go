package main

import (
	"testing"

	"checkin/server/internal/httpapi"
)

func TestShopLinksConfig(t *testing.T) {
	t.Parallel()
	const template = "https://affiliate.example/redirect?url={url}"
	const app = "https://t.me/checkin_bot/parts"
	for _, tc := range []struct {
		name, template, app string
		want                httpapi.ShopLinksConfig
	}{
		{name: "unset"},
		{name: "both valid", template: " " + template + " ", app: app,
			want: httpapi.ShopLinksConfig{KolesaDaromCPATemplate: template, PartsAppURL: app}},
		{name: "missing placeholder", template: "https://affiliate.example/redirect", app: app,
			want: httpapi.ShopLinksConfig{PartsAppURL: app}},
		{name: "insecure", template: "http://affiliate.example/?url={url}", app: "http://garage.example/parts/"},
		{name: "javascript", template: "javascript:alert('{url}')", app: "javascript:alert(1)"},
		{name: "missing hostname", template: "https:///?url={url}", app: "/parts/"},
		{name: "malformed URL", template: "https://affiliate.example/?bad=%zz&url={url}", app: "https://garage.example/parts app"},
		{name: "malformed escapes", template: template + "&bad=%", app: app + "?bad=%zz"},
		{name: "repeated placeholder", template: template + "&other={url}"},
		{name: "placeholder in host", template: "https://{url}.example/"},
		{name: "placeholder in authority", template: "https://example:{url}/"},
		{name: "userinfo", template: "https://user@affiliate.example/?url={url}", app: "https://user@garage.example/parts/"},
		{name: "raw CRLF", template: template + "\r", app: "\n" + app},
		{name: "encoded CRLF", template: template + "&bad=%0d", app: app + "#%0A"},
		{name: "nested CRLF", template: template + "&bad=%250A", app: app + "?bad=%250D"},
		{name: "embedded VIN", template: template + "&id=x1HGCM82633A000000x", app: app + "/1hgcm82633a000000"},
		{name: "nested VIN", template: template + "&id=%2531HGCM82633A000000", app: app + "/%252531HGCM82633A000000"},
		{name: "escaped percent with nested VIN", template: template + "&literal=%25&id=%2531HGCM82633A000000", app: app + "?literal=%25&id=%2531HGCM82633A000000"},
		{name: "valid escaped content", template: template + "&discount=10%25", app: app + "?label=two%20words",
			want: httpapi.ShopLinksConfig{KolesaDaromCPATemplate: template + "&discount=10%25", PartsAppURL: app + "?label=two%20words"}},
		{name: "valid template only", template: template, app: "https://garage.example/{url}",
			want: httpapi.ShopLinksConfig{KolesaDaromCPATemplate: template}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := map[string]string{"SHOP_KD_CPA_TEMPLATE": tc.template, "BOT_PARTS_APP_URL": tc.app}
			if got := shopLinksConfig(func(key string) string { return env[key] }); got != tc.want {
				t.Fatalf("shopLinksConfig = %+v, want %+v", got, tc.want)
			}
		})
	}
}
