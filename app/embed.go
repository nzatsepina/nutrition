// Package app holds the page's files, so that the program that serves them is one file.
package app

import "embed"

// Files leaves out viewer.html, which opens the page in frames and is for development only.
//
//go:embed index.html css js fonts
var Files embed.FS
