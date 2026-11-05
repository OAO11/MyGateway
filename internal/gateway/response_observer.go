package gateway

import (
	"bufio"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"github.com/andybalholm/brotli"
	"io"
	"strings"
	"sync"
	"time"
)

// Observe decoded bytes while the gateway forwards the original wire bytes.
// An observation failure must never replace or corrupt the upstream response.
type responseObserver struct {
	parser  *UsageParser
	started time.Time
	pipe    *io.PipeWriter
	done    chan struct{}
	once    sync.Once
}

func observeResponse(parser *UsageParser, encoding string, started time.Time) *responseObserver {
	o := &responseObserver{parser: parser, started: started}
	encoding = strings.ToLower(strings.TrimSpace(encoding))
	if encoding == "" || encoding == "identity" {
		return o
	}
	reader, writer := io.Pipe()
	o.pipe = writer
	o.done = make(chan struct{})
	go func() {
		defer close(o.done)
		defer reader.Close()
		var decoded io.Reader
		var closer io.Closer
		var err error
		switch encoding {
		case "gzip", "x-gzip":
			r, e := gzip.NewReader(reader)
			decoded, closer, err = r, r, e
		case "deflate":
			b := bufio.NewReader(reader)
			prefix, e := b.Peek(2)
			if e != nil {
				err = e
				break
			}
			if prefix[0]&15 == 8 && (int(prefix[0])*256+int(prefix[1]))%31 == 0 {
				r, e := zlib.NewReader(b)
				decoded, closer, err = r, r, e
			} else {
				r := flate.NewReader(b)
				decoded, closer = r, r
			}
		case "br":
			decoded = brotli.NewReader(reader)
		default:
			parser.Note = "unsupported_content_encoding"
			return
		}
		if err != nil {
			parser.Note = "compressed_capture_failed"
			return
		}
		if closer != nil {
			defer closer.Close()
		}
		const maximum = 64 << 20
		buffer := make([]byte, 32<<10)
		total := 0
		for {
			n, e := decoded.Read(buffer)
			total += n
			if total > maximum {
				parser.Note = "compressed_capture_limit"
				return
			}
			if n > 0 {
				parser.Push(buffer[:n], float64(time.Since(started).Microseconds())/1000)
			}
			if e != nil {
				if e != io.EOF {
					parser.Note = "compressed_capture_failed"
				}
				return
			}
		}
	}()
	return o
}
func (o *responseObserver) Push(b []byte) {
	if o.pipe != nil {
		_, _ = o.pipe.Write(b)
		return
	}
	o.parser.Push(b, float64(time.Since(o.started).Microseconds())/1000)
}
func (o *responseObserver) Close() {
	o.once.Do(func() {
		if o.pipe != nil {
			_ = o.pipe.Close()
			<-o.done
		}
	})
}
