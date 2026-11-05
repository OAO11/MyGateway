package gateway

import (
	"context"
	"errors"
	"sync"
)

type PromptResult struct {
	Cancelled bool
	Value     any
	Err       error
}
type prompt struct {
	ctx                  context.Context
	view                 M
	presented, executing bool
	result               chan PromptResult
	execute              func(any) (any, error)
}
type Prompts struct {
	mu       sync.Mutex
	active   *prompt
	OnChange func(M)
}

func (p *Prompts) View() M {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.active == nil {
		return nil
	}
	return copyOf(p.active.view)
}
func (p *Prompts) emit() {
	if p.OnChange != nil {
		p.OnChange(p.View())
	}
}
func (p *Prompts) Busy() bool { p.mu.Lock(); defer p.mu.Unlock(); return p.active != nil }
func (p *Prompts) Executing() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.active != nil && p.active.executing
}
func (p *Prompts) Request(ctx context.Context, view M, execute func(any) (any, error)) (PromptResult, error) {
	p.mu.Lock()
	if p.active != nil {
		p.mu.Unlock()
		return PromptResult{}, errors.New("已有确认操作，请先完成或取消")
	}
	v := copyOf(view)
	v["id"] = ID("prompt_")
	v["phase"] = "ready"
	v["error"] = ""
	if v["confirmLabel"] == nil {
		v["confirmLabel"] = "确认"
	}
	a := &prompt{ctx: ctx, view: v, result: make(chan PromptResult, 1), execute: execute}
	p.active = a
	p.mu.Unlock()
	p.emit()
	select {
	case result := <-a.result:
		return result, result.Err
	case <-ctx.Done():
		p.mu.Lock()
		if p.active == a && !a.executing {
			p.active = nil
			p.mu.Unlock()
			p.emit()
			return PromptResult{}, ctx.Err()
		}
		p.mu.Unlock()
		result := <-a.result
		return result, result.Err
	}
}
func (p *Prompts) Progress(phase string) {
	p.mu.Lock()
	if p.active != nil && p.active.executing {
		p.active.view["phase"] = phase
	}
	p.mu.Unlock()
	p.emit()
}
func (p *Prompts) Answer(input M) error {
	p.mu.Lock()
	a := p.active
	if a == nil || str(a.view["id"]) != str(input["id"]) {
		p.mu.Unlock()
		return nil
	}
	if input["presented"] == true {
		a.presented = true
		p.mu.Unlock()
		return nil
	}
	if a.executing {
		p.mu.Unlock()
		return nil
	}
	if input["confirmed"] == false {
		p.active = nil
		p.mu.Unlock()
		a.result <- PromptResult{Cancelled: true}
		p.emit()
		return nil
	}
	if input["confirmed"] != true || !a.presented || a.view["phase"] != "ready" {
		p.mu.Unlock()
		return nil
	}
	a.executing = true
	a.view["phase"] = "validating"
	a.view["error"] = ""
	p.mu.Unlock()
	p.emit()
	go func() {
		var value any = true
		var e error
		if a.execute != nil {
			value, e = a.execute(input["value"])
		}
		p.mu.Lock()
		if e != nil && a.view["kind"] == "file" && a.ctx.Err() == nil {
			a.executing = false
			a.view["phase"] = "ready"
			a.view["error"] = e.Error()
			p.mu.Unlock()
			p.emit()
			return
		}
		if p.active == a {
			p.active = nil
		}
		p.mu.Unlock()
		a.result <- PromptResult{Value: value, Err: e}
		p.emit()
	}()
	return nil
}
func (p *Prompts) Cancel() {
	p.mu.Lock()
	a := p.active
	cancel := a != nil && !a.executing
	if cancel {
		p.active = nil
	}
	p.mu.Unlock()
	if cancel {
		a.result <- PromptResult{Cancelled: true}
		p.emit()
	}
}
