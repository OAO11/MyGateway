package desktop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"mygateway/internal/gateway"
)

type Service struct {
	mu          sync.RWMutex
	backend     *gateway.Backend
	app         *application.App
	window      *application.WebviewWindow
	dataDir     string
	testing     bool
	version     string
	ready       chan struct{}
	updateReady sync.Once
	startErr    error
}

func NewService(dataDir string, testing bool, version ...string) *Service {
	appVersion := ""
	if len(version) > 0 {
		appVersion = version[0]
	}
	return &Service{dataDir: dataDir, testing: testing, version: appVersion, ready: make(chan struct{})}
}
func Attach(s *Service, app *application.App, window *application.WebviewWindow) {
	s.app = app
	s.window = window
}
func (s *Service) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	home, _ := os.UserHomeDir()
	env := os.Getenv
	if s.testing {
		home = filepath.Join(s.dataDir, "test-home")
		if e := os.MkdirAll(home, 0700); e != nil {
			return e
		}
		env = func(string) string { return "" }
	}
	hooks := gateway.DesktopHooks{
		Changed: func() { s.app.Event.Emit("gateway:changed") },
		Prompt:  func(state gateway.M) { s.app.Event.Emit("gateway:prompt", state) },
		ChooseDirectory: func(dir string) (string, error) {
			dialog := s.app.Dialog.OpenFile().SetTitle("选择文件所在文件夹").CanChooseDirectories(true).CanChooseFiles(false).CanCreateDirectories(true).AttachToWindow(s.window)
			if filepath.IsAbs(dir) {
				dialog.SetDirectory(dir)
			}
			return dialog.PromptForSingleSelection()
		},
		ChooseFile: func(dir string, extensions []string) (string, error) {
			dialog := s.app.Dialog.OpenFile().SetTitle("选择要导入的文件").CanChooseFiles(true).CanChooseDirectories(false).CanCreateDirectories(false).AttachToWindow(s.window)
			if filepath.IsAbs(dir) {
				dialog.SetDirectory(dir)
			}
			patterns := make([]string, len(extensions))
			for i, extension := range extensions {
				patterns[i] = "*." + extension
			}
			filter := strings.Join(patterns, ";")
			dialog.AddFilter("支持的文件 ("+filter+")", filter)
			return dialog.PromptForSingleSelection()
		},
		OpenPath: func(path string) error { return s.app.Browser.OpenFile(path) },
		Clipboard: func(text string) error {
			if !s.app.Clipboard.SetText(text) {
				return errors.New("写入剪贴板失败")
			}
			return nil
		},
		InstallUpdate: func(installer string) error {
			if s.testing {
				return errors.New("验证模式不启动更新安装包")
			}
			root, e := filepath.Abs(filepath.Join(s.dataDir, "temp", "updates"))
			if e != nil {
				return e
			}
			candidate, e := filepath.Abs(installer)
			if e != nil {
				return e
			}
			rel, e := filepath.Rel(root, candidate)
			if e != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
				return errors.New("更新文件不在应用数据目录中")
			}
			if info, e := os.Stat(candidate); e != nil || !info.Mode().IsRegular() {
				return errors.New("更新安装包不存在")
			}
			executable, e := os.Executable()
			if e != nil {
				return e
			}
			installDir, e := filepath.Abs(filepath.Dir(executable))
			if e != nil {
				return e
			}
			// The helper acknowledges readiness and waits for this process to exit.
			// ServiceShutdown flushes the databases and stops scripts before installation.
			if e = launchUpdateProcess(candidate, installDir); e != nil {
				return e
			}
			go func() {
				time.Sleep(650 * time.Millisecond)
				if s.app != nil {
					s.app.Quit()
				}
			}()
			return nil
		},
		Autostart: func(enabled bool) error {
			if s.testing {
				return errors.New("验证模式不修改开机启动")
			}
			if enabled {
				return s.app.Autostart.EnableWithOptions(application.AutostartOptions{Identifier: "MyGatewayGo", Arguments: []string{"--hidden"}})
			}
			return s.app.Autostart.Disable()
		},
	}
	b, e := gateway.OpenBackend(ctx, gateway.BackendOptions{DataDir: s.dataDir, Home: home, Env: env, Hooks: hooks, AppVersion: s.version, UpdateSupported: !s.testing && s.setupInstallDetected(), SkipDetection: s.testing, SkipGateway: s.testing})
	s.mu.Lock()
	s.backend = b
	s.startErr = e
	s.mu.Unlock()
	close(s.ready)
	return e
}
func (s *Service) setupInstallDetected() bool {
	executable, e := os.Executable()
	if e != nil {
		return false
	}
	marker := filepath.Join(filepath.Dir(executable), "mygateway-go.install")
	info, e := os.Stat(marker)
	return e == nil && info.Mode().IsRegular()
}
func (s *Service) ServiceShutdown() error {
	s.mu.RLock()
	b := s.backend
	s.mu.RUnlock()
	if b != nil {
		return b.Close()
	}
	return nil
}
func (s *Service) Invoke(ctx context.Context, method string, payload any) (any, error) {
	select {
	case <-s.ready:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	s.mu.RLock()
	b, e := s.backend, s.startErr
	s.mu.RUnlock()
	if e != nil {
		return nil, e
	}
	result, err := b.Invoke(ctx, method, payload)
	if method == "snapshot" && err == nil {
		s.updateReady.Do(func() { signalUpdateReady(os.Args[1:]) })
	}
	return result, err
}
func (s *Service) PromptState() gateway.M {
	s.mu.RLock()
	b := s.backend
	s.mu.RUnlock()
	if b == nil || b.Prompts == nil {
		return nil
	}
	return b.Prompts.View()
}
func (s *Service) AnswerPrompt(payload gateway.M) error {
	s.mu.RLock()
	b := s.backend
	s.mu.RUnlock()
	if b == nil {
		return errors.New("应用尚未就绪")
	}
	return b.Prompts.Answer(payload)
}
func CanQuit(s *Service) bool {
	s.mu.RLock()
	b := s.backend
	s.mu.RUnlock()
	if b == nil {
		return true
	}
	if b.Prompts.Executing() {
		s.window.Show()
		s.window.Focus()
		return false
	}
	b.Prompts.Cancel()
	return true
}
func Toggle(s *Service) {
	go func() {
		_, e := s.Invoke(context.Background(), "toggleGateway", nil)
		if e != nil {
			s.app.Dialog.Error().SetTitle("网关操作失败").SetMessage(e.Error()).AttachToWindow(s.window).Show()
		}
	}()
}
