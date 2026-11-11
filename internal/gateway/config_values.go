package gateway

import (
	"bytes"
	"reflect"

	"github.com/pelletier/go-toml/v2"
)

// Configuration values must not pass through JSON: that turns TOML integers into
// floats, loses precision above 2^53 and converts date/time values into strings.
func cloneConfig[T any](value T) T {
	var clone func(reflect.Value) reflect.Value
	clone = func(v reflect.Value) reflect.Value {
		switch v.Kind() {
		case reflect.Interface:
			if v.IsNil() {
				return v
			}
			out := reflect.New(v.Type()).Elem()
			out.Set(clone(v.Elem()))
			return out
		case reflect.Map:
			if v.IsNil() {
				return v
			}
			out := reflect.MakeMapWithSize(v.Type(), v.Len())
			for iter := v.MapRange(); iter.Next(); {
				out.SetMapIndex(iter.Key(), clone(iter.Value()))
			}
			return out
		case reflect.Slice:
			if v.IsNil() {
				return v
			}
			out := reflect.MakeSlice(v.Type(), v.Len(), v.Len())
			for i := 0; i < v.Len(); i++ {
				out.Index(i).Set(clone(v.Index(i)))
			}
			return out
		default:
			return v
		}
	}
	v := reflect.ValueOf(value)
	if !v.IsValid() {
		return value
	}
	return clone(v).Interface().(T)
}

// Compare TOML values by their TOML representation. int(0) and int64(0) are
// equivalent, while float64(0) must differ so an old invalid config is repaired.
func sameConfig(a, b any, format string) bool {
	if format != "toml" {
		return same(a, b)
	}
	aa, ea := toml.Marshal(M{"value": a})
	bb, eb := toml.Marshal(M{"value": b})
	return ea == nil && eb == nil && bytes.Equal(aa, bb)
}
