package syncstore

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/disk"
)

const (
	// RecordBytes is what every record, deletions included, adds to an account's usage.
	RecordBytes int64 = 512
	// DefaultMinFreeBytes is the free disk space below which a vault takes nothing new.
	DefaultMinFreeBytes int64 = 50 * 1024 * 1024 * 1024
	// VaultPurgePath erases an account's vault for good.
	VaultPurgePath = "/v1/sync/purge"

	vaultVersion           = 1
	vaultRequestsPerMinute = 1200
	lostVaultTTL           = 30 * 24 * time.Hour
	idleVaultTTL           = time.Hour
	lostDirName            = ".lost"
)

var (
	errErased = errors.New("syncstore: vault erased")

	vaultItemID = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,128}$`)
	vaultKeyID  = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

// VaultGrant is what a verified credential allows on one account's vault.
type VaultGrant struct {
	// Name is the vault's directory name, from VaultName or VaultNameFromDigest.
	Name string
	// QuotaBytes caps the account's usage.
	QuotaBytes int64
	// Purge allows erasing the vault, and nothing else.
	Purge bool
}

// VaultName is the directory name of an account's vault.
func VaultName(account string) string {
	sum := sha256.Sum256([]byte("ns:" + account))
	return VaultNameFromDigest(hex.EncodeToString(sum[:16]))
}

// VaultNameFromDigest names a vault whose account is already gone.
func VaultNameFromDigest(digest string) string { return "acc-" + digest }

// VaultOptions configures a Vault.
type VaultOptions struct {
	// Dir holds the vaults and LedgerDir their ledgers. They are separate so that losing or
	// rolling back the first one is noticed.
	Dir, LedgerDir    string
	Verify            func(credential string) (VaultGrant, bool)
	MaxItems          int   // <=0 -> DefaultMaxItems, deletions included
	MinFreeBytes      int64 // <=0 -> DefaultMinFreeBytes
	RequestsPerMinute int   // <=0 -> vaultRequestsPerMinute, per account
	Now               func() time.Time
	Logf              func(string, ...any)
}

// Vault serves /v1/sync/* to an account service that already knows who is asking. Unlike Store it
// keeps deletions forever, ties a vault to one encryption key, refuses unconditional writes and
// starts a new generation when its data is older than its ledger.
type Vault struct {
	dir, ledgerDir string
	verify         func(string) (VaultGrant, bool)
	maxItems       int
	minFree        int64
	rpm            int
	now            func() time.Time
	logf           func(string, ...any)
	limiter        *minuteLimiter
	freeBytes      func(string) (int64, error)
	fsync          func(*os.File) error

	mu     sync.Mutex
	states map[string]*vaultState
}

type vaultState struct {
	mu   sync.Mutex
	name string
	// data is nil until the vault is read, and again after a failed write: the disk decides.
	data         *vaultData
	ledgerBehind bool
	lastUsed     time.Time
}

type vaultData struct {
	Version    int                   `json:"version"`
	Generation int64                 `json:"generation"`
	Revision   int64                 `json:"revision"`
	KeyID      string                `json:"keyId"`
	UpdatedAt  *int64                `json:"updatedAt"`
	Items      map[string]*vaultItem `json:"items"`
}

type vaultItem struct {
	Domain        string  `json:"domain"`
	ItemID        string  `json:"itemId"`
	SchemaVersion int     `json:"schemaVersion"`
	ETag          string  `json:"etag"`
	Revision      int64   `json:"revision"`
	SizeBytes     int64   `json:"sizeBytes"`
	UpdatedAt     int64   `json:"updatedAt"`
	Deleted       bool    `json:"deleted"`
	DeviceID      *string `json:"deviceId"`
}

type vaultLedger struct {
	Generation int64 `json:"generation"`
	Revision   int64 `json:"revision"`
	Erased     bool  `json:"erased,omitempty"`
}

func (d *vaultData) used() int64 {
	used := int64(len(d.Items)) * RecordBytes
	for _, item := range d.Items {
		used += item.SizeBytes
	}
	return used
}

// NewVault creates a vault store rooted at opts.Dir.
func NewVault(opts VaultOptions) (*Vault, error) {
	if opts.Dir == "" || opts.LedgerDir == "" || opts.Verify == nil {
		return nil, errors.New("syncstore: a vault needs Dir, LedgerDir and Verify")
	}
	v := &Vault{
		dir:       opts.Dir,
		ledgerDir: opts.LedgerDir,
		verify:    opts.Verify,
		maxItems:  opts.MaxItems,
		minFree:   opts.MinFreeBytes,
		rpm:       opts.RequestsPerMinute,
		now:       opts.Now,
		logf:      opts.Logf,
		limiter:   newMinuteLimiter(),
		freeBytes: disk.Free,
		fsync:     (*os.File).Sync,
		states:    map[string]*vaultState{},
	}
	if v.maxItems <= 0 {
		v.maxItems = DefaultMaxItems
	}
	if v.minFree <= 0 {
		v.minFree = DefaultMinFreeBytes
	}
	if v.rpm <= 0 {
		v.rpm = vaultRequestsPerMinute
	}
	if v.now == nil {
		v.now = time.Now
	}
	if v.logf == nil {
		v.logf = func(string, ...any) {}
	}
	for _, dir := range []string{v.dir, v.ledgerDir} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
	}
	if _, err := v.freeBytes(v.dir); err != nil {
		return nil, fmt.Errorf("syncstore: free disk space is unknown: %w", err)
	}
	return v, nil
}

// vaultReply is built while the vault is locked and sent after, so a slow reader blocks nobody.
type vaultReply struct {
	status int
	header map[string]string
	json   any
	blob   []byte
}

func refuse(status int, code, message string, extra map[string]any) vaultReply {
	body := map[string]any{"error": code, "message": message}
	for k, val := range extra {
		body[k] = val
	}
	return vaultReply{status: status, json: body}
}

func invalid(message string) vaultReply {
	return refuse(http.StatusBadRequest, "invalid_request", message, nil)
}

func (a vaultReply) send(w http.ResponseWriter) {
	for name, value := range a.header {
		w.Header().Set(name, value)
	}
	switch {
	case a.blob != nil:
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", strconv.Itoa(len(a.blob)))
		w.WriteHeader(a.status)
		_, _ = w.Write(a.blob)
	case a.json != nil:
		writeJSON(w, a.status, a.json)
	default:
		w.WriteHeader(a.status)
	}
}

// ServeHTTP answers a request that carries a credential of the account service.
func (v *Vault) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	v.answer(r).send(w)
}

func (v *Vault) answer(r *http.Request) vaultReply {
	var grant VaultGrant
	ok := false
	if m := bearerPattern.FindStringSubmatch(r.Header.Get("Authorization")); m != nil {
		grant, ok = v.verify(m[1])
	}
	if !ok || grant.Purge != (r.URL.Path == VaultPurgePath) {
		return refuse(http.StatusUnauthorized, "unauthorized", "Unauthorized.", nil)
	}
	now := v.now()
	if !v.limiter.take(grant.Name, v.rpm, now) {
		reply := refuse(http.StatusTooManyRequests, "rate_limited", "Too many sync requests.", nil)
		reply.header = map[string]string{"Retry-After": strconv.FormatInt(60-now.Unix()%60, 10)}
		return reply
	}

	notFound := refuse(http.StatusNotFound, "not_found", "Not found.", nil)
	path := r.URL.Path
	if r.URL.EscapedPath() != path {
		return notFound
	}
	run := func(op func(*vaultState) vaultReply) vaultReply { return v.with(grant.Name, op) }
	switch r.Method + " " + path {
	case "POST " + VaultPurgePath:
		return v.purge(grant.Name)
	case "GET /v1/sync/status":
		return run(func(st *vaultState) vaultReply { return v.status(st, grant) })
	case "GET /v1/sync/items":
		return v.list(r, run)
	case "POST /v1/sync/reset":
		generation, ok := parseGeneration(r)
		if !ok {
			return invalid("Header X-Sync-Vault-Generation must be a positive integer.")
		}
		return run(func(st *vaultState) vaultReply { return v.reset(st, generation) })
	}
	rest, ok := strings.CutPrefix(path, "/v1/sync/items/")
	if !ok {
		return notFound
	}
	domain, itemID, ok := strings.Cut(rest, "/")
	if !ok || domain == "" || itemID == "" || strings.Contains(itemID, "/") {
		return notFound
	}
	switch r.Method {
	case http.MethodGet, http.MethodPut, http.MethodDelete:
	default:
		return notFound
	}
	if !isValidDomain(domain) || !vaultItemID.MatchString(itemID) || itemID == "." || strings.Contains(itemID, "..") {
		return invalid("Invalid sync domain or item id.")
	}
	if r.Method == http.MethodGet {
		return run(func(st *vaultState) vaultReply { return v.get(st, domain, itemID) })
	}
	write, refusal := parseVaultWrite(r, domain, itemID)
	if refusal != nil {
		return *refusal
	}
	if r.Method == http.MethodPut {
		return run(func(st *vaultState) vaultReply { return v.put(st, grant, write) })
	}
	return run(func(st *vaultState) vaultReply { return v.remove(st, write) })
}

func parseGeneration(r *http.Request) (int64, bool) {
	n, err := strconv.ParseInt(r.Header.Get("X-Sync-Vault-Generation"), 10, 64)
	return n, err == nil && n > 0
}

type vaultWrite struct {
	domain, itemID string
	generation     int64
	keyID          string
	schemaVersion  int
	deviceID       *string
	ifMatch        *etagCondition
	create         bool
	blob           []byte
}

// parseVaultWrite reads a PUT or DELETE in full before the vault is locked.
func parseVaultWrite(r *http.Request, domain, itemID string) (vaultWrite, *vaultReply) {
	bad := func(message string) (vaultWrite, *vaultReply) {
		reply := invalid(message)
		return vaultWrite{}, &reply
	}
	in := vaultWrite{domain: domain, itemID: itemID, keyID: r.Header.Get("X-Sync-Key-Id")}
	var ok bool
	if in.generation, ok = parseGeneration(r); !ok {
		return bad("Header X-Sync-Vault-Generation must be a positive integer.")
	}
	if !vaultKeyID.MatchString(in.keyID) {
		return bad("Header X-Sync-Key-Id must be 32 lowercase hexadecimal characters.")
	}
	if in.deviceID, ok = parseDeviceIDHeader(r.Header.Get("X-Sync-Device-Id")); !ok {
		return bad("Header X-Sync-Device-Id is invalid.")
	}
	in.ifMatch = parseETagCondition(r.Header.Get("If-Match"))
	ifNoneMatch := parseETagCondition(r.Header.Get("If-None-Match"))
	in.create = ifNoneMatch != nil && ifNoneMatch.wildcard
	if in.ifMatch != nil && in.ifMatch.wildcard {
		return bad("If-Match must name an ETag.")
	}
	if r.Method == http.MethodDelete {
		if in.ifMatch == nil || ifNoneMatch != nil {
			return bad("A delete needs If-Match.")
		}
		return in, nil
	}
	if (in.ifMatch != nil) == in.create || (ifNoneMatch != nil && !in.create) {
		return bad("A write needs either If-Match or If-None-Match: *.")
	}
	if in.schemaVersion, ok = parsePositiveIntHeader(r.Header.Get("X-Sync-Schema-Version")); !ok {
		return bad("Header X-Sync-Schema-Version must be a positive integer.")
	}
	blob, err := io.ReadAll(io.LimitReader(r.Body, MaxItemBytes+1))
	if int64(len(blob)) > MaxItemBytes || r.ContentLength > MaxItemBytes {
		reply := refuse(http.StatusRequestEntityTooLarge, "item_too_large",
			fmt.Sprintf("Sync item exceeds the %d byte limit.", MaxItemBytes), nil)
		return vaultWrite{}, &reply
	}
	if err != nil {
		return bad("The request body ended early.")
	}
	in.blob = blob
	return in, nil
}

func (v *Vault) state(name string) *vaultState {
	v.mu.Lock()
	defer v.mu.Unlock()
	st, ok := v.states[name]
	if !ok {
		st = &vaultState{name: name}
		v.states[name] = st
	}
	return st
}

// with runs op on the account's vault, loaded and locked.
func (v *Vault) with(name string, op func(*vaultState) vaultReply) vaultReply {
	st := v.state(name)
	st.mu.Lock()
	defer st.mu.Unlock()
	st.lastUsed = v.now()
	if err := v.load(st); err != nil {
		return v.failed(st, "load", err)
	}
	reply := op(st)
	if reply.status == http.StatusOK && st.data != nil {
		if reply.header == nil {
			reply.header = map[string]string{}
		}
		reply.header["X-Sync-Used-Bytes"] = strconv.FormatInt(st.data.used(), 10)
	}
	return reply
}

// failed drops what is in memory, so that the next request starts from what reached the disk.
func (v *Vault) failed(st *vaultState, operation string, err error) vaultReply {
	st.data = nil
	if errors.Is(err, errErased) {
		return refuse(http.StatusForbidden, "vault_erased", "This sync vault was erased with its account.", nil)
	}
	v.logf("sync vault %s: %s failed: %v", st.name, operation, err)
	if errors.Is(err, syscall.ENOSPC) {
		return storeFull()
	}
	return refuse(http.StatusInternalServerError, "internal", "The sync vault is unavailable.", nil)
}

func storeFull() vaultReply {
	return refuse(http.StatusInsufficientStorage, "store_full", "The sync store is out of disk space.", nil)
}

func (v *Vault) vaultDir(st *vaultState) string  { return filepath.Join(v.dir, st.name) }
func (v *Vault) indexPath(st *vaultState) string { return filepath.Join(v.vaultDir(st), "index.json") }
func (v *Vault) ledgerPath(st *vaultState) string {
	return filepath.Join(v.ledgerDir, st.name+".json")
}
func (v *Vault) blobPath(st *vaultState, generation int64, etag string) string {
	return filepath.Join(v.vaultDir(st), "blobs", strconv.FormatInt(generation, 10), etag)
}

func readJSON(path string, into any) (bool, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(raw, into); err != nil {
		return false, fmt.Errorf("corrupt %s: %w", filepath.Base(path), err)
	}
	return true, nil
}

func (v *Vault) load(st *vaultState) error {
	if st.data != nil {
		return nil
	}
	var ledger vaultLedger
	hasLedger, err := readJSON(v.ledgerPath(st), &ledger)
	if err != nil {
		return err
	}
	if ledger.Erased {
		return errErased
	}
	var data vaultData
	hasIndex, err := readJSON(v.indexPath(st), &data)
	if err != nil {
		return err
	}
	if hasIndex && (data.Version != vaultVersion || data.Generation <= 0 || data.Items == nil) {
		return errors.New("corrupt index.json: unexpected fields")
	}
	if hasLedger {
		behind := data.Generation < ledger.Generation ||
			(data.Generation == ledger.Generation && data.Revision < ledger.Revision)
		if !hasIndex || behind {
			if err := v.setAside(st); err != nil {
				return err
			}
			generation := v.nextGeneration(ledger.Generation)
			v.logf("sync vault %s: data is older than its ledger; starting generation %d", st.name, generation)
			return v.start(st, generation)
		}
	} else if !hasIndex {
		return v.start(st, v.now().Unix())
	}
	st.data = &data
	v.sweepBlobs(st)
	if ledger != (vaultLedger{Generation: data.Generation, Revision: data.Revision}) {
		v.saveLedger(st)
	}
	return nil
}

// nextGeneration follows the clock, so that a vault rebuilt from nothing never reuses a number.
func (v *Vault) nextGeneration(previous int64) int64 {
	return max(previous+1, v.now().Unix())
}

// start writes an empty vault over whatever the index held.
func (v *Vault) start(st *vaultState, generation int64) error {
	st.data = &vaultData{Version: vaultVersion, Generation: generation, Items: map[string]*vaultItem{}}
	if err := v.save(st); err != nil {
		return err
	}
	v.sweepBlobs(st)
	return nil
}

// save commits the index and then the ledger. The other order would make a power cut between the
// two look like lost data.
func (v *Vault) save(st *vaultState) error {
	raw, err := json.Marshal(st.data)
	if err != nil {
		return err
	}
	if err := v.writeFile(v.indexPath(st), raw); err != nil {
		return err
	}
	v.saveLedger(st)
	return nil
}

func (v *Vault) saveLedger(st *vaultState) {
	err := v.writeLedger(st, vaultLedger{Generation: st.data.Generation, Revision: st.data.Revision})
	st.ledgerBehind = err != nil
	if err != nil {
		v.logf("sync vault %s: the ledger is not written yet: %v", st.name, err)
	}
}

func (v *Vault) writeLedger(st *vaultState, ledger vaultLedger) error {
	raw, err := json.Marshal(ledger)
	if err != nil {
		return err
	}
	return v.writeFile(v.ledgerPath(st), raw)
}

func (v *Vault) setAside(st *vaultState) error {
	lost := filepath.Join(v.dir, lostDirName)
	if err := v.mkdir(lost); err != nil {
		return err
	}
	// The time drives removal; the random part keeps two set aside in one second apart.
	target := filepath.Join(lost, fmt.Sprintf("%s.%d.%s", st.name, v.now().Unix(), generateTombstoneETag()))
	err := os.Rename(v.vaultDir(st), target)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return errors.Join(v.syncDir(lost), v.syncDir(v.dir))
}

// sweepBlobs removes ciphertext the index does not name: leftovers of a write cut short, of a
// reset or of a delete.
func (v *Vault) sweepBlobs(st *vaultState) {
	keep := make(map[string]bool, len(st.data.Items))
	for _, item := range st.data.Items {
		if !item.Deleted {
			keep[item.ETag] = true
		}
	}
	remove := func(path string) {
		if err := os.RemoveAll(path); err != nil {
			v.logf("sync vault %s: a leftover stays on disk: %v", st.name, err)
		}
	}
	children := func(dir string) []os.DirEntry {
		entries, err := os.ReadDir(dir)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			v.logf("sync vault %s: leftovers are not checked: %v", st.name, err)
		}
		return entries
	}
	dir := v.vaultDir(st)
	for _, entry := range children(dir) {
		if strings.HasPrefix(entry.Name(), ".sync-") {
			remove(filepath.Join(dir, entry.Name()))
		}
	}
	blobs, current := filepath.Join(dir, "blobs"), strconv.FormatInt(st.data.Generation, 10)
	for _, entry := range children(blobs) {
		if entry.Name() != current {
			remove(filepath.Join(blobs, entry.Name()))
		}
	}
	for _, entry := range children(filepath.Join(blobs, current)) {
		if !keep[entry.Name()] {
			remove(filepath.Join(blobs, current, entry.Name()))
		}
	}
}

func (v *Vault) status(st *vaultState, grant VaultGrant) vaultReply {
	active := 0
	for _, item := range st.data.Items {
		if !item.Deleted {
			active++
		}
	}
	return vaultReply{status: http.StatusOK, json: map[string]any{
		"enabled":         true,
		"vaultGeneration": st.data.Generation,
		"keyId":           nullable(st.data.KeyID),
		"cursor":          st.data.Revision,
		"usedBytes":       st.data.used(),
		"quotaBytes":      grant.QuotaBytes,
		"itemCount":       active,
		"updatedAt":       st.data.UpdatedAt,
	}}
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func (v *Vault) list(r *http.Request, run func(func(*vaultState) vaultReply) vaultReply) vaultReply {
	q := r.URL.Query()
	domain := q.Get("domain")
	if domain != "" && !isValidDomain(domain) {
		return invalid("Unsupported sync domain.")
	}
	since := int64(0)
	if raw := q.Get("since"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n < 0 {
			return invalid("Query parameter `since` must be a non-negative integer.")
		}
		since = n
	}
	includeDeleted := q.Has("since")
	switch q.Get("includeDeleted") {
	case "":
	case "1", "true":
		includeDeleted = true
	case "0", "false":
		includeDeleted = false
	default:
		return invalid("Query parameter `includeDeleted` must be 0 or 1.")
	}
	return run(func(st *vaultState) vaultReply {
		items := make([]vaultItem, 0, len(st.data.Items))
		for _, item := range st.data.Items {
			if item.Revision > since && (domain == "" || item.Domain == domain) && (includeDeleted || !item.Deleted) {
				items = append(items, *item)
			}
		}
		sort.Slice(items, func(i, j int) bool { return items[i].Revision < items[j].Revision })
		return vaultReply{status: http.StatusOK, json: map[string]any{
			"vaultGeneration": st.data.Generation,
			"keyId":           nullable(st.data.KeyID),
			"nextCursor":      st.data.Revision,
			"items":           items,
		}}
	})
}

func (v *Vault) get(st *vaultState, domain, itemID string) vaultReply {
	item := st.data.Items[itemKey(domain, itemID)]
	if item == nil {
		return refuse(http.StatusNotFound, "not_found", "Sync item not found.", nil)
	}
	header := map[string]string{
		"ETag":                    `"` + item.ETag + `"`,
		"X-Sync-Revision":         strconv.FormatInt(item.Revision, 10),
		"X-Sync-Schema-Version":   strconv.Itoa(item.SchemaVersion),
		"X-Sync-Vault-Generation": strconv.FormatInt(st.data.Generation, 10),
		"X-Sync-Updated-At":       strconv.FormatInt(item.UpdatedAt, 10),
	}
	if item.DeviceID != nil {
		header["X-Sync-Device-Id"] = *item.DeviceID
	}
	if item.Deleted {
		reply := refuse(http.StatusGone, "item_deleted", "Sync item was deleted.", map[string]any{
			"domain":          item.Domain,
			"itemId":          item.ItemID,
			"deleted":         true,
			"etag":            item.ETag,
			"revision":        item.Revision,
			"updatedAt":       item.UpdatedAt,
			"deviceId":        item.DeviceID,
			"vaultGeneration": st.data.Generation,
		})
		reply.header = header
		return reply
	}
	blob, err := os.ReadFile(v.blobPath(st, st.data.Generation, item.ETag))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return v.failed(st, "read", err)
	}
	// An ETag starts with the content's hash, so a damaged file is a missing one.
	if err != nil || !strings.HasPrefix(item.ETag, contentHash(blob)+"-") {
		v.logf("sync vault %s: a ciphertext is missing or damaged", st.name)
		return refuse(http.StatusNotFound, "blob_missing", "The ciphertext of this sync item is missing.", map[string]any{
			"etag": item.ETag, "revision": item.Revision,
		})
	}
	return vaultReply{status: http.StatusOK, header: header, blob: blob}
}

func contentHash(blob []byte) string {
	sum := sha256.Sum256(blob)
	return hex.EncodeToString(sum[:8])
}

// checkVault refuses a write meant for another generation or encrypted with another key.
func checkVault(st *vaultState, in vaultWrite) *vaultReply {
	if in.generation != st.data.Generation {
		reply := generationMismatch(st)
		return &reply
	}
	if st.data.KeyID != "" && in.keyID != st.data.KeyID {
		reply := refuse(http.StatusConflict, "key_mismatch", "The sync vault is encrypted with another key.", map[string]any{
			"keyId": st.data.KeyID,
		})
		return &reply
	}
	return nil
}

func generationMismatch(st *vaultState) vaultReply {
	return refuse(http.StatusConflict, "vault_generation_mismatch", "Sync vault generation does not match the current vault.", map[string]any{
		"vaultGeneration": st.data.Generation,
	})
}

func etagMismatch(item *vaultItem) vaultReply {
	extra := map[string]any{"etag": nil, "revision": 0}
	if item != nil {
		extra["etag"], extra["revision"] = item.ETag, item.Revision
	}
	return refuse(http.StatusPreconditionFailed, "etag_mismatch", "Sync item ETag precondition failed.", extra)
}

func (v *Vault) put(st *vaultState, grant VaultGrant, in vaultWrite) vaultReply {
	if refusal := checkVault(st, in); refusal != nil {
		return *refusal
	}
	key := itemKey(in.domain, in.itemID)
	existing := st.data.Items[key]
	if in.create {
		if existing != nil && !existing.Deleted {
			return etagMismatch(existing)
		}
	} else if existing == nil || !containsString(in.ifMatch.tags, existing.ETag) {
		return etagMismatch(existing)
	}

	growth := int64(len(in.blob))
	if existing != nil {
		growth -= existing.SizeBytes
	} else {
		if len(st.data.Items) >= v.maxItems {
			return refuse(http.StatusRequestEntityTooLarge, "item_limit_exceeded",
				fmt.Sprintf("Sync vault reached the limit of %d records.", v.maxItems), nil)
		}
		growth += RecordBytes
	}
	// Over a lowered quota or on a full disk, replacing an item with a smaller one still helps.
	if growth > 0 {
		if used := st.data.used(); used+growth > grant.QuotaBytes {
			return refuse(http.StatusRequestEntityTooLarge, "storage_quota_exceeded", "The sync vault is out of space.", map[string]any{
				"usedBytes": used, "quotaBytes": grant.QuotaBytes,
			})
		}
		free, err := v.freeBytes(v.dir)
		if err != nil {
			return v.failed(st, "free space check", err)
		}
		if free < v.minFree {
			return storeFull()
		}
	}

	etag := generateETag(in.blob)
	if err := v.writeFile(v.blobPath(st, st.data.Generation, etag), in.blob); err != nil {
		return v.failed(st, "write", err)
	}
	updatedAt := v.now().UnixMilli()
	st.data.Revision++
	st.data.KeyID = in.keyID
	st.data.UpdatedAt = &updatedAt
	item := &vaultItem{
		Domain: in.domain, ItemID: in.itemID, SchemaVersion: in.schemaVersion, ETag: etag,
		Revision: st.data.Revision, SizeBytes: int64(len(in.blob)), UpdatedAt: updatedAt, DeviceID: in.deviceID,
	}
	st.data.Items[key] = item
	if err := v.save(st); err != nil {
		return v.failed(st, "write", err)
	}
	v.removeBlob(st, existing)
	return vaultReply{status: http.StatusOK, json: map[string]any{
		"domain": item.Domain, "itemId": item.ItemID, "etag": item.ETag, "revision": item.Revision,
		"sizeBytes": item.SizeBytes, "updatedAt": item.UpdatedAt,
		"vaultGeneration": st.data.Generation, "usedBytes": st.data.used(),
	}}
}

func (v *Vault) removeBlob(st *vaultState, item *vaultItem) {
	if item == nil || item.Deleted {
		return
	}
	if err := os.Remove(v.blobPath(st, st.data.Generation, item.ETag)); err != nil && !errors.Is(err, os.ErrNotExist) {
		v.logf("sync vault %s: a replaced ciphertext stays on disk: %v", st.name, err)
	}
}

func (v *Vault) remove(st *vaultState, in vaultWrite) vaultReply {
	if refusal := checkVault(st, in); refusal != nil {
		return *refusal
	}
	key := itemKey(in.domain, in.itemID)
	existing := st.data.Items[key]
	if existing == nil || !containsString(in.ifMatch.tags, existing.ETag) {
		return etagMismatch(existing)
	}
	item := *existing
	if !existing.Deleted {
		updatedAt := v.now().UnixMilli()
		st.data.Revision++
		st.data.UpdatedAt = &updatedAt
		item.ETag, item.Revision, item.SizeBytes, item.UpdatedAt, item.Deleted = generateTombstoneETag(), st.data.Revision, 0, updatedAt, true
		if in.deviceID != nil {
			item.DeviceID = in.deviceID
		}
		st.data.Items[key] = &item
		if err := v.save(st); err != nil {
			return v.failed(st, "delete", err)
		}
		v.removeBlob(st, existing)
	}
	return vaultReply{status: http.StatusOK, json: map[string]any{
		"domain": item.Domain, "itemId": item.ItemID, "deleted": true, "revision": item.Revision,
		"updatedAt": item.UpdatedAt, "vaultGeneration": st.data.Generation, "usedBytes": st.data.used(),
	}}
}

func (v *Vault) reset(st *vaultState, generation int64) vaultReply {
	if generation != st.data.Generation {
		return generationMismatch(st)
	}
	if err := v.start(st, v.nextGeneration(generation)); err != nil {
		return v.failed(st, "reset", err)
	}
	return vaultReply{status: http.StatusOK, json: map[string]any{
		"vaultGeneration": st.data.Generation, "usedBytes": 0,
	}}
}

// purge erases a vault for good. The ledger goes first: once it says erased, no write that is
// still on its way can bring the vault back, even if the files are only removed on a retry.
func (v *Vault) purge(name string) vaultReply {
	st := v.state(name)
	st.mu.Lock()
	defer st.mu.Unlock()
	st.data, st.ledgerBehind = nil, false
	var ledger vaultLedger
	if _, err := readJSON(v.ledgerPath(st), &ledger); err != nil {
		v.logf("sync vault %s: erasing over an unreadable ledger: %v", name, err)
	}
	if !ledger.Erased {
		ledger.Erased = true
		if err := v.writeLedger(st, ledger); err != nil {
			return v.failed(st, "erase", err)
		}
	}
	if err := v.eraseFiles(st); err != nil {
		return v.failed(st, "erase", err)
	}
	return vaultReply{status: http.StatusNoContent}
}

func (v *Vault) eraseFiles(st *vaultState) error {
	if err := os.RemoveAll(v.vaultDir(st)); err != nil {
		return err
	}
	if err := v.syncDir(v.dir); err != nil {
		return err
	}
	lost := filepath.Join(v.dir, lostDirName)
	entries, err := os.ReadDir(lost)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), st.name+".") {
			if err := os.RemoveAll(filepath.Join(lost, entry.Name())); err != nil {
				return err
			}
		}
	}
	return v.syncDir(lost)
}

// Maintain catches up ledgers, forgets idle vaults and removes old ones set aside. It is meant to
// run every minute.
func (v *Vault) Maintain() {
	now := v.now()
	v.mu.Lock()
	states := make([]*vaultState, 0, len(v.states))
	for _, st := range v.states {
		states = append(states, st)
	}
	v.mu.Unlock()
	for _, st := range states {
		st.mu.Lock()
		if st.data != nil && st.ledgerBehind {
			v.saveLedger(st)
		}
		if !st.ledgerBehind && now.Sub(st.lastUsed) > idleVaultTTL {
			st.data = nil
		}
		st.mu.Unlock()
	}

	lost := filepath.Join(v.dir, lostDirName)
	entries, err := os.ReadDir(lost)
	if err != nil {
		return
	}
	for _, entry := range entries {
		parts := strings.Split(entry.Name(), ".")
		if len(parts) != 3 {
			continue
		}
		since, err := strconv.ParseInt(parts[1], 10, 64)
		if err != nil || now.Sub(time.Unix(since, 0)) < lostVaultTTL {
			continue
		}
		if err := os.RemoveAll(filepath.Join(lost, entry.Name())); err != nil {
			v.logf("sync vault: an old vault stays set aside: %v", err)
		}
	}
}

// mkdir creates dir and the parents it lacks, each one durable before the next.
func (v *Vault) mkdir(dir string) error {
	err := os.Mkdir(dir, 0o700)
	if errors.Is(err, os.ErrExist) {
		return nil
	}
	if errors.Is(err, os.ErrNotExist) {
		if err := v.mkdir(filepath.Dir(dir)); err != nil {
			return err
		}
		err = os.Mkdir(dir, 0o700)
	}
	if err != nil {
		return err
	}
	return v.syncDir(filepath.Dir(dir))
}

func (v *Vault) syncDir(dir string) error {
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	return errors.Join(v.fsync(f), f.Close())
}

// writeFile replaces path and returns once the new content survives a power cut.
func (v *Vault) writeFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := v.mkdir(dir); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".sync-*") // CreateTemp makes it 0600.
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if err == nil {
		err = v.fsync(tmp)
	}
	if err := errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return err
	}
	return v.syncDir(dir)
}
