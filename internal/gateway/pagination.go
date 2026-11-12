package gateway

import "slices"

var paginationPageSizes = [...]int{10, 20, 50, 100, 200}

func validPaginationPageSize(size int) bool {
	return slices.Contains(paginationPageSizes[:], size)
}
