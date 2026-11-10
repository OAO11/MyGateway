package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"mygateway/internal/updatepack"
)

const maxSetupDownloadAttempts = 3

var errUpdateDownloadIdle = errors.New("下载连接连续 45 秒没有返回数据，请检查代理或网络")

type retryableUpdateError struct{ err error }

func (e retryableUpdateError) Error() string   { return e.err.Error() }
func (e retryableUpdateError) Unwrap() error   { return e.err }
func markRetryableUpdateError(err error) error { return retryableUpdateError{err: err} }
func isRetryableUpdateError(err error) bool {
	var retryable retryableUpdateError
	return errors.As(err, &retryable)
}

// Cancel the actual HTTP request, including redirects, headers and body reads.
// Reset only when data arrives: a slow but active transfer is allowed to continue.
func (u *AppUpdater) downloadContext(parent context.Context) (context.Context, func(), func()) {
	ctx, cancel := context.WithCancelCause(parent)
	timer := time.AfterFunc(u.downloadIdleTimeout, func() { cancel(errUpdateDownloadIdle) })
	return ctx, func() { timer.Reset(u.downloadIdleTimeout) }, func() { timer.Stop(); cancel(context.Canceled) }
}
func updateTransferError(ctx context.Context, err error) error {
	if cause := context.Cause(ctx); cause != nil {
		if errors.Is(cause, errUpdateDownloadIdle) {
			return markRetryableUpdateError(cause)
		}
		return cause
	}
	return err
}
func (u *AppUpdater) updateDownloadProgress(count, total int64, receiving bool) {
	u.mu.Lock()
	u.status.Downloaded = count
	u.status.Total = total
	u.status.Progress = int(min(count*100/total, 100))
	if receiving {
		u.status.Retrying = false
	}
	u.mu.Unlock()
	u.emit()
}
func (u *AppUpdater) retryDownload(ctx context.Context, operation func() error) error {
	for attempt := 1; attempt <= maxSetupDownloadAttempts; attempt++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		u.mu.Lock()
		u.status.Status = "downloading"
		u.status.Attempt = attempt
		u.status.MaxAttempts = maxSetupDownloadAttempts
		u.status.Retrying = attempt > 1
		u.mu.Unlock()
		u.emit()
		if attempt > 1 {
			timer := time.NewTimer(u.downloadRetryDelay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
		err := operation()
		if err == nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !isRetryableUpdateError(err) {
			return err
		}
		if attempt == maxSetupDownloadAttempts {
			return fmt.Errorf("下载失败，已尝试 %d 次；请检查代理或网络后点击“重试更新”。详情：%w", attempt, err)
		}
	}
	return errors.New("更新包下载失败")
}

type updateActivityReader struct {
	reader   io.Reader
	received func()
}

func (r updateActivityReader) Read(p []byte) (int, error) {
	n, err := r.reader.Read(p)
	if n > 0 {
		r.received()
	}
	return n, err
}

func (u *AppUpdater) downloadChecksums(ctx context.Context, asset releaseAsset) (raw []byte, err error) {
	err = u.retryDownload(ctx, func() error {
		requestCtx, received, stop := u.downloadContext(ctx)
		defer stop()
		response, e := u.request(requestCtx, fmt.Sprintf("/repos/%s/releases/assets/%d", updateRepository, asset.ID), "application/octet-stream")
		if e != nil {
			return updateTransferError(requestCtx, e)
		}
		defer response.Body.Close()
		raw, e = io.ReadAll(io.LimitReader(updateActivityReader{response.Body, received}, (128<<10)+1))
		if e != nil {
			return updateTransferError(requestCtx, markRetryableUpdateError(fmt.Errorf("更新包校验文件下载中断：%w", e)))
		}
		if len(raw) > 128<<10 {
			return errors.New("更新包校验文件过大")
		}
		return updateTransferError(requestCtx, nil)
	})
	return
}

func (u *AppUpdater) download(release updateRelease) (string, *os.File, error) {
	ctx, cancel := context.WithTimeout(u.ctx, 30*time.Minute)
	defer cancel()
	raw, err := u.downloadChecksums(ctx, release.Checksums)
	if err != nil {
		return "", nil, err
	}
	expected, err := checksumFor(raw, release.Setup.Name)
	if err != nil {
		return "", nil, err
	}
	if (release.Setup.Digest != "" && release.Setup.Digest != "sha256:"+expected) || (release.SHA256 != "" && release.SHA256 != expected) {
		return "", nil, errors.New("GitHub 更新包摘要与校验文件不一致")
	}
	root := filepath.Join(u.store.Dir, "temp", "updates")
	if _, err = safeLocalPath(root, true); err != nil {
		return "", nil, err
	}
	if err = os.MkdirAll(root, 0700); err != nil {
		return "", nil, err
	}
	_ = updatepack.CleanupCache(root, u.Snapshot().CurrentVersion)
	// Installation can fail after a successful download. Recheck size and hash
	// before reusing any retained package, including after an application restart.
	entries, err := os.ReadDir(root)
	if err != nil {
		return "", nil, err
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "update-") {
			continue
		}
		cached := filepath.Join(root, entry.Name(), release.Setup.Name)
		if _, e := safeLocalPath(cached, false); e != nil {
			continue
		}
		info, e := os.Stat(cached)
		if e != nil || !info.Mode().IsRegular() || info.Size() != release.Setup.Size {
			continue
		}
		lease, e := updatepack.LeaseStage(filepath.Dir(cached))
		if e != nil {
			continue
		}
		u.mu.Lock()
		u.status.Status = "verifying"
		u.mu.Unlock()
		u.emit()
		digest, e := updatepack.HashFile(cached)
		if err := ctx.Err(); err != nil {
			lease.Close()
			return "", nil, err
		}
		if e == nil && digest == expected {
			u.updateDownloadProgress(release.Setup.Size, release.Setup.Size, true)
			return cached, lease, nil
		}
		lease.Close()
	}
	dir, err := os.MkdirTemp(root, "update-")
	if err != nil {
		return "", nil, err
	}
	lease, err := updatepack.LeaseStage(dir)
	if err != nil {
		return "", nil, err
	}
	complete := false
	defer func() {
		if !complete {
			lease.Close()
			_ = os.RemoveAll(dir)
		}
	}() // Newly-created child of the validated staging directory.
	partial := filepath.Join(dir, release.Setup.Name+".partial")
	file, err := os.OpenFile(partial, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", nil, err
	}
	defer file.Close() // Close before cleanup on Windows, including all failure paths.
	var count int64
	err = u.retryDownload(ctx, func() error {
		var attemptErr error
		count, attemptErr = u.downloadSetupAttempt(ctx, release.Setup, file, count)
		return attemptErr
	})
	if err != nil {
		return "", nil, err
	}
	u.mu.Lock()
	u.status.Status = "verifying"
	u.status.Downloaded = count
	u.status.Progress = 100
	u.status.Retrying = false
	u.mu.Unlock()
	u.emit()
	if err = file.Sync(); err != nil {
		return "", nil, err
	}
	if _, err = file.Seek(0, io.SeekStart); err != nil {
		return "", nil, err
	}
	hash := sha256.New()
	if _, err = io.Copy(hash, file); err != nil {
		return "", nil, err
	}
	if hex.EncodeToString(hash.Sum(nil)) != expected {
		return "", nil, errors.New("更新包 SHA256 校验失败，已停止更新并删除下载文件，请重试更新")
	}
	if err = ctx.Err(); err != nil {
		return "", nil, err
	}
	if err = file.Close(); err != nil {
		return "", nil, err
	}
	installer := filepath.Join(dir, release.Setup.Name)
	if err = os.Rename(partial, installer); err != nil {
		return "", nil, err
	}
	complete = true
	_ = updatepack.CleanupCache(root, u.Snapshot().CurrentVersion)
	return installer, lease, nil
}

func (u *AppUpdater) downloadSetupAttempt(ctx context.Context, asset releaseAsset, file *os.File, offset int64) (count int64, err error) {
	count = offset
	// A broken final chunk can still contain all bytes. The full-file SHA256 below
	// is required even in this case; never request an out-of-bounds Range.
	if count == asset.Size {
		return count, nil
	}
	requestCtx, received, stop := u.downloadContext(ctx)
	defer stop()
	response, err := u.requestAsset(requestCtx, fmt.Sprintf("/repos/%s/releases/assets/%d", updateRepository, asset.ID), "application/octet-stream", count)
	if err != nil {
		return count, updateTransferError(requestCtx, err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusPartialContent {
		if err = validateUpdateContentRange(response.Header.Get("Content-Range"), count, asset.Size); err != nil {
			return count, err
		}
	} else if count > 0 {
		// Range is optional for servers/proxies. A full response must replace the
		// partial file, never append a second copy of the installer.
		if err = file.Truncate(0); err != nil {
			return count, err
		}
		if _, err = file.Seek(0, io.SeekStart); err != nil {
			return count, err
		}
		count = 0
	}
	remaining := asset.Size - count
	if response.ContentLength >= 0 && response.ContentLength != remaining {
		return count, errors.New("更新包响应大小与发布信息不一致，请重新检查更新")
	}
	u.updateDownloadProgress(count, asset.Size, false)
	reader := io.LimitReader(response.Body, remaining+1)
	buffer := make([]byte, 128<<10)
	lastProgress := time.Time{}
	for {
		n, readErr := reader.Read(buffer)
		if n > 0 {
			received()
			if int64(n) > asset.Size-count {
				return count, errors.New("更新包响应超出发布大小，已停止更新")
			}
			written, writeErr := file.Write(buffer[:n])
			count += int64(written)
			if writeErr != nil {
				return count, writeErr
			}
			if written != n {
				return count, io.ErrShortWrite
			}
			if time.Since(lastProgress) >= 250*time.Millisecond {
				u.updateDownloadProgress(count, asset.Size, true)
				lastProgress = time.Now()
			}
		}
		if readErr != nil {
			u.updateDownloadProgress(count, asset.Size, n > 0)
			if requestCtx.Err() != nil {
				return count, updateTransferError(requestCtx, readErr)
			}
			if readErr == io.EOF && count == asset.Size {
				return count, nil
			}
			if readErr == io.EOF {
				readErr = io.ErrUnexpectedEOF
			}
			return count, markRetryableUpdateError(fmt.Errorf("更新包下载连接提前中断（已下载 %d/%d 字节）：%w", count, asset.Size, readErr))
		}
	}
}

func validateUpdateContentRange(value string, expectedStart, expectedTotal int64) error {
	fields := strings.Fields(value)
	if len(fields) != 2 || fields[0] != "bytes" {
		return errors.New("GitHub 返回的更新包范围信息无效")
	}
	bounds := strings.Split(fields[1], "/")
	if len(bounds) != 2 {
		return errors.New("GitHub 返回的更新包范围信息无效")
	}
	ends := strings.Split(bounds[0], "-")
	if len(ends) != 2 {
		return errors.New("GitHub 返回的更新包范围信息无效")
	}
	start, e1 := strconv.ParseInt(ends[0], 10, 64)
	end, e2 := strconv.ParseInt(ends[1], 10, 64)
	total, e3 := strconv.ParseInt(bounds[1], 10, 64)
	if e1 != nil || e2 != nil || e3 != nil || start != expectedStart || end != expectedTotal-1 || start > end || total != expectedTotal {
		return errors.New("GitHub 返回的更新包范围与已下载内容不一致")
	}
	return nil
}
