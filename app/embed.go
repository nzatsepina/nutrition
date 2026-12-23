// Package app holds the page's files, so that the program that serves them is one file.
package app

import "embed"

// Files is the whole page.
//
//go:embed index.html css js fonts
var Files embed.FS
