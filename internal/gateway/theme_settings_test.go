package gateway

import "testing"

func TestThemeIsValidatedPersistedAndPublished(t *testing.T) {
	b := syncStatusBackend(t)
	for _, invalid := range []M{
		{"preset": "custom", "hue": 360, "saturation": 100},
		{"preset": "custom", "hue": 10, "saturation": 141},
		{"preset": "Bad Name", "hue": 10, "saturation": 50},
	} {
		if _, err := b.Invoke(t.Context(), "saveTheme", invalid); err == nil {
			t.Fatalf("theme %v was accepted", invalid)
		}
	}
	if _, err := b.Invoke(t.Context(), "saveTheme", M{"preset": "custom", "hue": 162, "saturation": 79}); err != nil {
		t.Fatal(err)
	}
	if got := b.Store.Snapshot().Theme; got != (Theme{Preset: "custom", Hue: 162, Saturation: 79}) {
		t.Fatalf("stored theme = %+v", got)
	}
	dir, codec := b.Store.Dir, b.Store.codec
	if err := b.Store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	theme := object(reopened.Public()["theme"])
	if theme["preset"] != "custom" || integer(theme["hue"]) != 162 || integer(theme["saturation"]) != 79 {
		t.Fatalf("published theme after reopen = %v", theme)
	}
}
