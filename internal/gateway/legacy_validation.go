package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"slices"
	"strings"
)

func slicesContainsInt(values []int, v int) bool { return slices.Contains(values, v) }
func readLegacyFile(path string, limit int64) ([]byte, error) {
	if _, e := safeLocalPath(path, false); e != nil {
		return nil, e
	}
	st, e := os.Stat(path)
	if e != nil {
		return nil, e
	}
	if !st.Mode().IsRegular() || st.Size() > limit {
		return nil, errors.New("旧数据文件过大或不是普通文件")
	}
	return os.ReadFile(path)
}
func readLegacyOptional(path string, limit int64) ([]byte, error) {
	b, e := readLegacyFile(path, limit)
	if os.IsNotExist(e) {
		return nil, nil
	}
	return b, e
}
func walkLegacyRows(ctx context.Context, path, table string, fn func(M) error) (int, error) {
	db, e := openSessionDB(path, false)
	if e != nil {
		return 0, e
	}
	defer db.Close()
	tx, e := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if e != nil {
		return 0, e
	}
	defer tx.Rollback()
	rows, e := tx.QueryContext(ctx, "SELECT * FROM "+sqlQuote(table)+" ORDER BY seq")
	if e != nil {
		return 0, e
	}
	defer rows.Close()
	columns, e := rows.Columns()
	if e != nil {
		return 0, e
	}
	count := 0
	for rows.Next() {
		if e = ctx.Err(); e != nil {
			return count, e
		}
		values := make([]any, len(columns))
		dest := make([]any, len(columns))
		for i := range dest {
			dest[i] = &values[i]
		}
		if e = rows.Scan(dest...); e != nil {
			return count, e
		}
		row := M{}
		for i, key := range columns {
			if data, ok := values[i].([]byte); ok {
				row[key] = string(data)
			} else {
				row[key] = values[i]
			}
		}
		if e = fn(row); e != nil {
			return count, e
		}
		count++
	}
	return count, rows.Err()
}
func validateLegacyState(state *State, data []byte) error {
	if state.Port < 1 || state.Port > 65535 || state.GatewayToken == "" || len(state.Providers) > 10000 {
		return errors.New("旧配置端口、凭据或供应商数量无效")
	}
	if state.Providers == nil {
		state.Providers = []Provider{}
	}
	if state.Clients == nil {
		state.Clients = map[string]Client{}
	}
	raw := M{}
	if e := json.Unmarshal(data, &raw); e != nil {
		return e
	}
	rawProviders := arrayOf(raw["providers"])
	seen := map[string]bool{}
	for i, p := range state.Providers {
		if !regexp.MustCompile(`^p_[A-Za-z0-9_-]{1,64}$`).MatchString(p.ID) || seen[p.ID] || len(p.Models) > 10000 {
			return errors.New("旧供应商身份或模型数量无效")
		}
		seen[p.ID] = true
		if _, e := ValidateURL(p.BaseURL); e != nil {
			return e
		}
		if p.Name == "" || !slices.Contains([]string{"bearer", "x-api-key"}, p.AuthMode) {
			return errors.New("旧供应商名称或认证方式无效")
		}
		rawModels := arrayOf(object(rawProviders[i])["models"])
		for n := range p.Models {
			if n < len(rawModels) {
				if _, present := object(rawModels[n])["listed"]; !present {
					p.Models[n].Listed = len(p.Models[n].Clients) > 0
				}
			}
		}
		state.Providers[i] = p
	}
	for id, c := range state.Clients {
		if !slices.Contains(RoutingClients, id) || !slices.Contains([]string{"direct", "aggregate", "providers"}, c.Mode) {
			return errors.New("旧客户端接入模式无效")
		}
	}
	// Registry receipt paths are not migrated; fresh detection confirms npm ownership.
	state.LaunchAtLogin = false
	state.MenuOrder = slices.Clone(DefaultMenu)
	requested := stringsOf(raw["menuOrder"])
	if len(requested) == len(DefaultMenu) {
		seen := map[string]bool{}
		valid := true
		for _, id := range requested {
			if seen[id] || !slices.Contains(DefaultMenu, id) {
				valid = false
			}
			seen[id] = true
		}
		if valid {
			state.MenuOrder = requested
		}
	}
	state.GatewayToken = strings.TrimSpace(state.GatewayToken)
	return nil
}
