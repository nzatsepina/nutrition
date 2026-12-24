// Package preview holds the development preview: the page on an invented household. It is never
// part of the program that is shipped.
package preview

import "embed"

// Files leaves out viewer.html, which frames the page and so cannot be served with the page's rules.
//
//go:embed index.html *.js
var Files embed.FS
