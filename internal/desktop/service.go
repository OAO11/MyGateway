package desktop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"mygateway/internal/gateway"
)

type Service struct {
	mu       sync.RWMutex
	backend  *gateway.Backend
	app      *application.App
	window   *application.WebviewWindow
	dataDir  string
	testing  bool
	ready    chan struct{}
	startErr error
}

func NewService(dataDir string, testing bool) *Service {
	return &Service{dataDir: dataDir, testing: testing, ready: make(chan struct{})}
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
		OpenPath: func(path string) error { return s.app.Browser.OpenFile(path) },
		Clipboard: func(text string) error {
			if !s.app.Clipboard.SetText(text) {
				return errors.New("写入剪贴板失败")
			}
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
	b, e := gateway.OpenBackend(ctx, gateway.BackendOptions{DataDir: s.dataDir, Home: home, Env: env, Hooks: hooks, SkipDetection: s.testing, SkipGateway: s.testing})
	s.mu.Lock()
	s.backend = b
	s.startErr = e
	s.mu.Unlock()
	close(s.ready)
	return e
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
	return b.Invoke(ctx, method, payload)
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
