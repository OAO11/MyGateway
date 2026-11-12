package gateway

import (
	context "context"
	errors "errors"
)

func (b *Backend) invokeSystem(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "snapshot":
		return b.Snapshot()
	case "confirmAction":
		kind := str(input["kind"])
		if kind != "delete" {
			kind = "confirm"
		}
		return b.confirm(ctx, M{"kind": kind, "title": str(input["title"]), "text": str(input["text"]), "confirmLabel": "确认"}, nil)
	case "browseFiles", "chooseFileDirectory", "chooseFile":
		current := b.Prompts.View()
		if current == nil || current["id"] != input["id"] || current["kind"] != "file" || current["phase"] != "ready" {
			return nil, errors.New("文件选择窗口未打开")
		}
		if method == "browseFiles" {
			return BrowseFiles(input, stringsOf(object(current["file"])["extensions"]))
		}
		if method == "chooseFile" {
			return b.chooseFile(ctx, input, current)
		}
		if b.hooks.ChooseDirectory == nil {
			return nil, errors.New("原生目录选择不可用")
		}
		directory, e := safeLocalPath(str(input["directory"]), false)
		if e != nil {
			return nil, e
		}
		dir, e := b.hooks.ChooseDirectory(directory)
		if e != nil {
			return nil, e
		}
		next := b.Prompts.View()
		if dir == "" || next == nil || next["id"] != current["id"] {
			return M{"cancelled": true}, nil
		}
		return M{"cancelled": false, "directory": dir}, nil
	case "toggleGateway":
		return b.toggleGateway(ctx)
	case "openData", "scriptOpenDirectory":
		if b.hooks.OpenPath == nil {
			return nil, errors.New("无法打开文件夹")
		}
		dir := b.Store.Dir
		if method == "scriptOpenDirectory" {
			dir = b.Registry.ScriptDir
		}
		return M{"opened": true}, b.hooks.OpenPath(dir)
	case "importLegacyData":
		return b.importLegacy(ctx)
	default:
		return nil, errors.New("未知操作：" + method)
	}
}
