package gateway

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
)

func openSettingsDB(dir string) (*sql.DB, error) {
	if e := os.MkdirAll(dir, 0700); e != nil {
		return nil, e
	}
	path := filepath.Join(dir, "gateway.sqlite")
	if _, e := safeLocalPath(path, true); e != nil {
		return nil, e
	}
	db, e := sql.Open("sqlite", path)
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(1)
	var version int
	if e = db.QueryRow("PRAGMA user_version").Scan(&version); e != nil || version > 4 {
		db.Close()
		return nil, errors.New("配置数据库版本不支持，原文件保留")
	}
	_, e = db.Exec(`PRAGMA busy_timeout=5000;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS app_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS response_replay(scope TEXT NOT NULL,digest TEXT NOT NULL,created_at INTEGER NOT NULL,cipher TEXT NOT NULL,size INTEGER NOT NULL,PRIMARY KEY(scope,digest));
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS providers(id TEXT PRIMARY KEY,position INTEGER NOT NULL,name TEXT NOT NULL,secret_cipher TEXT NOT NULL,config TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS provider_keys(provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,position INTEGER NOT NULL,secret_cipher TEXT NOT NULL,PRIMARY KEY(provider_id,position));
 CREATE TABLE IF NOT EXISTS models(provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,id TEXT NOT NULL,position INTEGER NOT NULL,config TEXT NOT NULL,PRIMARY KEY(provider_id,id));
 CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY,config TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sync_status(client TEXT PRIMARY KEY,config TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS scripts(id TEXT PRIMARY KEY,position INTEGER NOT NULL,cipher TEXT NOT NULL);`)
	if e != nil {
		db.Close()
		return nil, e
	}
	return db, nil
}
func settingReady(db *sql.DB, key string) (bool, error) {
	var value string
	e := db.QueryRow("SELECT value FROM app_meta WHERE key=?", key).Scan(&value)
	if errors.Is(e, sql.ErrNoRows) {
		return false, nil
	}
	return value == "1", e
}
func closeSettingsDB(db *sql.DB) error {
	if db == nil {
		return nil
	}
	_, e := db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	return errors.Join(e, db.Close())
}
func (s *Store) Close() error { s.mu.Lock(); defer s.mu.Unlock(); return closeSettingsDB(s.db) }
func OpenStore(dir string, codec Codec) (result *Store, err error) {
	if codec == nil {
		codec, err = OpenDataCodec(dir)
		if err != nil {
			return nil, err
		}
	}
	db, err := openSettingsDB(dir)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			db.Close()
		}
	}()
	s := &Store{Dir: dir, codec: codec, db: db, state: DefaultState()}
	ready, err := settingReady(db, "state_ready")
	if err != nil {
		return nil, err
	}
	if ready {
		if err = s.load(); err != nil {
			return nil, err
		}
		return s, nil
	}
	oldPath := filepath.Join(dir, "state.json")
	raw, err := readJSONFile(oldPath, 32<<20)
	if err != nil {
		return nil, err
	}
	if raw != nil {
		if err = json.Unmarshal(raw, &s.state); err != nil {
			return nil, fmt.Errorf("配置文件损坏，已保留: %w", err)
		}
		if s.state.Version != 2 {
			return nil, errors.New("请选择导入旧版本数据，不能直接覆盖旧数据目录")
		}
		s.state.GatewayToken, err = codec.Decrypt(s.state.GatewayToken)
		if err != nil {
			return nil, fmt.Errorf("无法解密旧网关配置: %w", err)
		}
		for i := range s.state.Providers {
			s.state.Providers[i].Secret, err = reencrypt(codec, s.state.Providers[i].Secret)
			if err != nil {
				return nil, fmt.Errorf("无法解密旧供应商凭据: %w", err)
			}
		}
	}
	if err = s.persist(s.state); err != nil {
		return nil, err
	}
	if raw != nil {
		_ = os.Rename(oldPath, oldPath+".migrated")
	}
	return s, nil
}
func (s *Store) load() error {
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var raw string
	if e = tx.QueryRow("SELECT value FROM settings WHERE key='state'").Scan(&raw); e != nil {
		return e
	}
	if e = json.Unmarshal([]byte(raw), &s.state); e != nil {
		return e
	}
	if s.state.Version != 2 {
		return errors.New("配置数据版本无效")
	}
	s.state.GatewayToken, e = s.codec.Decrypt(s.state.GatewayToken)
	if e != nil {
		return e
	}
	providers, e := queryMaps(tx, "SELECT id,secret_cipher,config FROM providers ORDER BY position")
	if e != nil {
		return e
	}
	s.state.Providers = []Provider{}
	for _, row := range providers {
		var p Provider
		if e = json.Unmarshal([]byte(str(row["config"])), &p); e != nil {
			return e
		}
		if p.ID != str(row["id"]) {
			return errors.New("供应商身份数据损坏")
		}
		p.Secret = str(row["secret_cipher"])
		p.Models = []Model{}
		keys, e := queryMaps(tx, "SELECT position,secret_cipher FROM provider_keys WHERE provider_id=? ORDER BY position", p.ID)
		if e != nil {
			return e
		}
		if p.Secret != "" {
			if _, e = s.codec.Decrypt(p.Secret); e != nil {
				return e
			}
		}
		// Normalize identities before dropping unreadable extra keys, preserving their positions.
		savedRefs := p.KeyRefs
		p.KeyCiphers = make([]string, len(keys))
		refs := providerKeyRefs(p)
		p.KeyCiphers = nil
		p.KeyRefs = nil
		if p.Secret != "" && len(refs) > 0 {
			p.KeyRefs = append(p.KeyRefs, refs[0])
		}
		for _, key := range keys {
			position := integer(key["position"]) + 1
			ref := KeyRef{ID: fmt.Sprintf("k_legacy_%d", position+1), Label: fmt.Sprintf("key-%d", position+1)}
			if position < len(savedRefs) {
				ref = savedRefs[position]
			}
			if cipher := str(key["secret_cipher"]); cipher != "" {
				if _, err := s.codec.Decrypt(cipher); err == nil {
					p.KeyCiphers = append(p.KeyCiphers, cipher)
					p.KeyRefs = append(p.KeyRefs, ref)
				}
			}
		}
		if p.Secret == "" && len(p.KeyCiphers) > 0 {
			p.Secret, p.KeyCiphers = p.KeyCiphers[0], p.KeyCiphers[1:]
		}
		if savedRefs == nil && len(p.KeyCiphers) == len(keys) {
			p.KeyRefs = nil
		}
		models, e := queryMaps(tx, "SELECT config FROM models WHERE provider_id=? ORDER BY position", p.ID)
		if e != nil {
			return e
		}
		liveKeys := providerKeyRefs(p)
		for _, r := range models {
			var m Model
			if e = json.Unmarshal([]byte(str(r["config"])), &m); e != nil {
				return e
			}
			if m.KeyID == "" || slices.ContainsFunc(liveKeys, func(k KeyRef) bool { return k.ID == m.KeyID }) {
				p.Models = append(p.Models, m)
			}
		}
		s.state.Providers = append(s.state.Providers, p)
	}
	s.state.Clients = map[string]Client{}
	s.state.SyncStatus = map[string]M{}
	clients, e := queryMaps(tx, "SELECT id,config FROM clients")
	if e != nil {
		return e
	}
	for _, r := range clients {
		var c Client
		if e = json.Unmarshal([]byte(str(r["config"])), &c); e != nil {
			return e
		}
		s.state.Clients[str(r["id"])] = c
	}
	statuses, e := queryMaps(tx, "SELECT client,config FROM sync_status")
	if e != nil {
		return e
	}
	for _, r := range statuses {
		var v M
		if e = json.Unmarshal([]byte(str(r["config"])), &v); e != nil {
			return e
		}
		s.state.SyncStatus[str(r["client"])] = v
	}
	return tx.Commit()
}
func (s *Store) persist(state State) error {
	state.Providers = slices.Clone(state.Providers)
	providers, clients, statuses := state.Providers, state.Clients, state.SyncStatus
	state.Providers = nil
	state.Clients = nil
	state.SyncStatus = nil
	var e error
	state.GatewayToken, e = s.codec.Encrypt(state.GatewayToken)
	if e != nil {
		return e
	}
	meta, e := json.Marshal(state)
	if e != nil {
		return e
	}
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if _, e = tx.Exec("DELETE FROM models;DELETE FROM provider_keys;DELETE FROM providers;DELETE FROM clients;DELETE FROM sync_status;"); e != nil {
		return e
	}
	if _, e = tx.Exec("INSERT INTO settings(key,value) VALUES('state',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", string(meta)); e != nil {
		return e
	}
	// Older builds cannot preserve stable key identities when editing providers.
	// Once identities are stored, refuse those builds instead of silently rerouting keys.
	var current int
	if e = tx.QueryRow("PRAGMA user_version").Scan(&current); e != nil {
		return e
	}
	schema := max(1, current)
	for _, p := range providers {
		if len(p.KeyCiphers) > 0 {
			schema = max(schema, 2)
		}
		if len(p.KeyRefs) > 0 {
			schema = max(schema, 3)
		}
		if slices.ContainsFunc(p.Models, func(m Model) bool { return m.KeyID != "" }) {
			schema = 4
		}
	}
	// persist replaces every model in this transaction. Migrate the now-empty
	// table only on the first scoped save; earlier builds must refuse this DB.
	if schema == 4 && current < 4 {
		if _, e = tx.Exec(`DROP TABLE models; CREATE TABLE models(provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,key_id TEXT NOT NULL,id TEXT NOT NULL,position INTEGER NOT NULL,config TEXT NOT NULL,PRIMARY KEY(provider_id,key_id,id))`); e != nil {
			return e
		}
	}
	if _, e = tx.Exec(fmt.Sprintf("PRAGMA user_version=%d", schema)); e != nil {
		return e
	}
	for position, p := range providers {
		models, secret, keyCiphers := p.Models, p.Secret, slices.Clone(p.KeyCiphers)
		p.Models = nil
		p.Secret = ""
		p.KeyCiphers = nil
		payload, e := json.Marshal(p)
		if e != nil {
			return e
		}
		if _, e = tx.Exec("INSERT INTO providers(id,position,name,secret_cipher,config) VALUES(?,?,?,?,?)", p.ID, position, p.Name, secret, string(payload)); e != nil {
			return e
		}
		for i, cipher := range keyCiphers {
			if _, e = tx.Exec("INSERT INTO provider_keys(provider_id,position,secret_cipher) VALUES(?,?,?)", p.ID, i, cipher); e != nil {
				return e
			}
		}
		for i, m := range models {
			payload, e := json.Marshal(m)
			if e != nil {
				return e
			}
			if schema == 4 {
				_, e = tx.Exec("INSERT INTO models(provider_id,key_id,id,position,config) VALUES(?,?,?,?,?)", p.ID, m.KeyID, m.ID, i, string(payload))
			} else {
				_, e = tx.Exec("INSERT INTO models(provider_id,id,position,config) VALUES(?,?,?,?)", p.ID, m.ID, i, string(payload))
			}
			if e != nil {
				return e
			}
		}
	}
	for id, c := range clients {
		payload, e := json.Marshal(c)
		if e != nil {
			return e
		}
		if _, e = tx.Exec("INSERT INTO clients(id,config) VALUES(?,?)", id, string(payload)); e != nil {
			return e
		}
	}
	for id, v := range statuses {
		payload, e := json.Marshal(v)
		if e != nil {
			return e
		}
		if _, e = tx.Exec("INSERT INTO sync_status(client,config) VALUES(?,?)", id, string(payload)); e != nil {
			return e
		}
	}
	if _, e = tx.Exec("INSERT INTO app_meta(key,value) VALUES('state_ready','1') ON CONFLICT(key) DO UPDATE SET value='1'"); e != nil {
		return e
	}
	return tx.Commit()
}
