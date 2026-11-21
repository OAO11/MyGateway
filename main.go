package main

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"io/fs"
	"log"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"mygateway/internal/desktop"
	"mygateway/internal/gateway"
	"mygateway/internal/updatepack"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed frontend/public/assets/icon.png
var appIcon []byte

//go:embed frontend/public/assets/tray.ico
var trayIcon []byte
var version = "0.4.69"

func main() {
	if slices.Contains(os.Args, "--version") {
		fmt.Println("My Gateway " + version)
		return
	}
	executable, e := os.Executable()
	if e != nil {
		log.Fatal(e)
	}
	root, testing, e := applicationDataRoot(executable, os.Getenv)
	if e != nil {
		log.Fatal(e)
	}
	dataDir, e := gateway.ResolveActiveDataDir(root)
	if e != nil {
		log.Fatal(e)
	}
	if slices.Contains(os.Args, "--cleanup-update-cache") {
		for _, temporary := range []string{"temp", "tmp"} {
			if err := updatepack.CleanupCache(filepath.Join(dataDir, temporary, "updates"), version); err != nil {
				fmt.Fprintln(os.Stderr, err)
			}
		}
		return
	}
	if e = prepareLocalRuntime(dataDir); e != nil {
		log.Fatal(e)
	}
	logFile, e := os.OpenFile(filepath.Join(dataDir, "logs", "desktop.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if e != nil {
		log.Fatal(e)
	}
	defer logFile.Close()
	logger := slog.New(slog.NewTextHandler(logFile, &slog.HandlerOptions{Level: slog.LevelInfo}))
	hash := sha256.Sum256([]byte(strings.ToLower(dataDir)))
	encryptionKey := sha256.Sum256([]byte("MyGateway.Wails.SingleInstance.v1"))
	service := desktop.NewService(dataDir, testing, version)
	var window *application.WebviewWindow
	show := func() {
		if window != nil {
			window.Show()
			window.Restore()
			window.Focus()
		}
	}
	frontend, e := fs.Sub(assets, "frontend/dist")
	if e != nil {
		log.Fatal(e)
	}
	windows := application.WindowsOptions{WebviewUserDataPath: filepath.Join(dataDir, "profile"), WebviewBrowserPath: filepath.Join(filepath.Dir(executable), "runtime", "webview2")}
	if testing {
		if port := os.Getenv("MY_GATEWAY_DEBUG_PORT"); port != "" {
			windows.AdditionalBrowserArgs = []string{"--remote-debugging-port=" + port}
		}
	}
	app := application.New(application.Options{Name: "My Gateway", Description: "本地 AI 客户端模型网关", Icon: appIcon, Logger: logger, Windows: windows, Services: []application.Service{application.NewService(service)}, Assets: application.AssetOptions{Handler: application.BundledAssetFileServer(frontend)}, SingleInstance: &application.SingleInstanceOptions{UniqueID: "com.mygateway.go." + hex.EncodeToString(hash[:8]), EncryptionKey: encryptionKey, OnSecondInstanceLaunch: func(application.SecondInstanceData) { show() }}, ShouldQuit: func() bool { return desktop.CanQuit(service) }})
	window = app.Window.NewWithOptions(application.WebviewWindowOptions{Name: "main", Title: "My Gateway", Width: 1360, Height: 900, MinWidth: 1000, MinHeight: 680, URL: "/", Hidden: slices.Contains(os.Args, "--hidden"), DevToolsEnabled: testing, DefaultContextMenuDisabled: !testing, BackgroundColour: application.NewRGB(245, 248, 253)})
	desktop.Attach(service, app, window)
	window.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) { window.Hide(); event.Cancel() })
	tray := app.SystemTray.New()
	tray.SetIcon(trayIcon)
	tray.SetTooltip("My Gateway · 本地模型网关")
	tray.OnClick(show)
	menu := app.NewMenu()
	menu.Add("打开 My Gateway").OnClick(func(*application.Context) { show() })
	menu.Add("开启 / 暂停网关").OnClick(func(*application.Context) { desktop.Toggle(service) })
	menu.AddSeparator()
	menu.Add("退出 My Gateway").OnClick(func(*application.Context) { app.Quit() })
	tray.SetMenu(menu)
	if e = app.Run(); e != nil {
		logger.Error("Application failed", "error", e)
		fmt.Fprintln(os.Stderr, e)
		os.Exit(1)
	}
}
