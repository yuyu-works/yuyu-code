package launch

import "time"

const (
	// tries is how often a version is started before it has to have proved itself.
	tries = 3
	// firstHeartbeat is how long a new version has until the account service takes a heartbeat.
	firstHeartbeat = 2 * time.Minute
	// proven is how long it has to run in one go.
	proven = 10 * time.Minute
	// patience is how long a version that is told to stop has before it is killed.
	patience = 10 * time.Second
)
