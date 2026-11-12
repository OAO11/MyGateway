package gateway

import "testing"

func TestValidPaginationPageSize(t *testing.T) {
	for _, size := range []int{10, 20, 50, 100, 200} {
		if !validPaginationPageSize(size) {
			t.Errorf("validPaginationPageSize(%d) = false", size)
		}
	}
	for _, size := range []int{0, 8, 15, 201} {
		if validPaginationPageSize(size) {
			t.Errorf("validPaginationPageSize(%d) = true", size)
		}
	}
}
