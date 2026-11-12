package gateway

import (
	context "context"
	errors "errors"
)

func (b *Backend) invokeSessions(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "sessions":
		b.Sessions.Ensure()
		return b.Sessions.Snapshot(), nil
	case "sessionTranscript":
		return b.Sessions.Transcript(ctx, input)
	case "refreshSessions":
		return M{"started": b.Sessions.Refresh()}, nil
	case "copySession":
		snapshot := b.Sessions.Snapshot()
		if snapshot.Deleting {
			return nil, errors.New("会话删除中，暂不能复制")
		}
		for _, session := range snapshot.Sessions {
			if session.Key == str(input["key"]) && session.DirectoryKey == str(input["directoryKey"]) {
				text := session.ID
				if input["type"] != "id" {
					var e error
					text, e = ResumeCommand(session)
					if e != nil {
						return nil, e
					}
				}
				if b.hooks.Clipboard == nil {
					return nil, errors.New("剪贴板不可用")
				}
				if e := b.hooks.Clipboard(text); e != nil {
					return nil, e
				}
				return M{"copied": true, "command": text}, nil
			}
		}
		return nil, errors.New("会话不属于所选目录，请刷新")
	case "deleteSessions":
		return b.deleteSessions(ctx, input)
	default:
		return nil, errors.New("未知操作：" + method)
	}
}
