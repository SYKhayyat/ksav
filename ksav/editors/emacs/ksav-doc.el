;;; ksav-doc.el --- What the engine says about this document  -*- lexical-binding: t; -*-

;; Copyright (C) 2026 The Ksav Authors
;; SPDX-License-Identifier: MIT OR Apache-2.0

;;; Commentary:

;; The questions about a document that the engine answers and the view used to
;; answer for itself (#442, #444): which way its prose reads, its outline, its
;; marks, its numbering, the deferred notes, the tag at a caret, the custom
;; styles, the brackets, the note scope and the page setup — and the editing
;; rules, which are questions too: what a new item in a list is, what a row of
;; a table is, where the caret stands in the structure, what a command becomes
;; at the caret, where a note goes when it is deleted.
;;
;; Every command here is one door onto one service and none of them decides a
;; rule of its own.  That is the whole of the move: the editor in the window and
;; Emacs ask the same engine, so a rule fixed for one is fixed for both.
;;
;; Offsets on this wire are UTF-16, as JavaScript counts them, and buffer
;; positions are not — `ksav-doc--offset' and `ksav-doc--position' are the one
;; crossing in each direction, and every command below goes through them.

;;; Code:

(require 'seq)
(require 'subr-x)
(require 'ksav-engine)

;; Defined in `ksav.el' — the front door, which requires this file and so cannot
;; be required by it.  Declared here so the byte-compiler reads it as a real
;; variable and not as a typo.
(defvar ksav--container)

;;;; ------------------------------------------------------------------ offsets

(defun ksav-doc--text ()
  "This buffer's document, widened, as the engine sees it."
  (save-restriction
    (widen)
    (buffer-substring-no-properties (point-min) (point-max))))

(defun ksav-doc--offset (text pos)
  "The UTF-16 offset in TEXT of buffer position POS.
A character outside the BMP is two units to the engine and one to Emacs, which
is the whole reason this is not `(1- pos)'."
  (let ((offset 0)
        (i 0))
    (while (< i (1- pos))
      (setq offset (+ offset (if (> (aref text i) #xFFFF) 2 1)))
      (setq i (1+ i)))
    offset))

(defun ksav-doc--position (text offset)
  "The buffer position for a UTF-16 OFFSET in TEXT."
  (save-restriction
    (widen)
    (funcall (ksav--utf16-positions text) offset)))

(defun ksav-doc--replace (text offset &optional to)
  "Replace this buffer with TEXT, leaving point at UTF-16 OFFSET.
When TO is given, the region from OFFSET to TO is left selected."
  (let ((inhibit-read-only t))
    (save-restriction
      (widen)
      (erase-buffer)
      (insert text)
      (goto-char (ksav-doc--position text offset))
      (when to
        (set-mark (ksav-doc--position text to))))))

(defun ksav-doc--apply (answer text)
  "Apply the edit ANSWER carries, over the document TEXT it answered about.
Returns non-nil when the buffer changed.

The shapes are the engine's own and there are three of them: a whole-text
`edit' with its `caret' (and sometimes `to', the other end of what is left
selected), an `edit' that only inserts at `caret', and the range form a hide
or a fold answers — `text', `from', `to' and `select'."
  (let* ((edit (alist-get 'edit answer))
         (whole (alist-get 'text edit))
         (range (alist-get 'text answer))
         (insert (alist-get 'insert edit))
         (caret (alist-get 'caret edit))
         (from (alist-get 'from answer))
         (to (alist-get 'to answer)))
    (cond
     ((and edit whole)
      ;; A whole-text edit with no caret keeps the caret where it was: a row
      ;; inserted into a table must not also move the writer to line one.
      (ksav-doc--replace whole
                         (or caret
                             (min (ksav-doc--offset text (point))
                                  (ksav-doc--offset whole (1+ (length whole)))))
                         (alist-get 'to edit))
      t)
     ((and edit insert)
      (let ((inhibit-read-only t))
        (save-restriction
          (widen)
          (goto-char (ksav-doc--position text (or caret 0)))
          (insert insert)))
      t)
     ((and (not edit) (stringp range) from to)
      (let ((inhibit-read-only t))
        (save-restriction
          (widen)
          (goto-char (ksav-doc--position text from))
          (delete-region (point) (ksav-doc--position text to))
          (insert range))
        (let ((sel (alist-get 'select answer))
              (now (ksav-doc--text)))
          (goto-char (ksav-doc--position now (car sel)))
          (set-mark (ksav-doc--position now (cadr sel)))))
      t)
     (t nil))))

(defun ksav-doc--insert-plan (snippet &optional from to)
  "Ask the engine's `insertedit' service how SNIPPET lands at the caret.
FROM and TO are buffer positions; when omitted the active region is used, or
the caret alone.  The engine answers with the snippet to splice and the caret
inside it, a whole-document rewrite, a refusal, or a note that needs the note
chooser.  The splice and the rewrite are applied here and the answer is
returned; nil means nothing changed."
  (let* ((text (ksav-doc--text))
         (start (or from (if (use-region-p) (region-beginning) (point))))
         (end (or to (if (use-region-p) (region-end) start)))
         (sel (if (> end start)
                  (buffer-substring-no-properties start end)
                ""))
         (answer (ksav-ask "insertedit"
                           `((text . ,text)
                             (pos . ,(ksav-doc--offset text start))
                             (to . ,(ksav-doc--offset text end))
                             (selText . ,sel)
                             (snippet . ,snippet)
                             (op . "plan"))))
         (result (alist-get 'result answer))
         (kind (alist-get 'kind result)))
    (cond
     ((null result)
      (message "Ksav: the engine planned nothing for that snippet")
      nil)
     ((equal kind "refuse")
      (message "Ksav: that cannot go here — %s" (alist-get 'reason result))
      nil)
     ((equal kind "rewrite")
      (ksav-doc--replace (or (alist-get 'text result) "")
                         (or (alist-get 'caret result) 0))
      t)
     ((equal kind "edit")
      (let* ((new (or (alist-get 'text result) ""))
             (at (or (alist-get 'cursor result) 0))
             (inhibit-read-only t))
        (save-restriction
          (widen)
          (goto-char start)
          (delete-region start end)
          (insert new)
          (goto-char (+ start (1- (ksav-doc--position new at)))))
        t))
     ((equal kind "note")
      ;; A note is a layout the window's note chooser builds.  Emacs has no
      ;; chooser yet, so the marker is inserted and the caret left at its end
      ;; rather than pretending the note's body was made.
      (message "Ksav: this is a note — the note chooser is not in Emacs yet")
      (let ((inhibit-read-only t))
        (save-restriction
          (widen)
          (goto-char start)
          (delete-region start end)
          (insert (or (alist-get 'marker result) snippet))))
      t)
     (t
      (message "Ksav: the engine planned nothing for that snippet")
      nil))))

;;;; ---------------------------------------------------- the document's answers

(defun ksav-direction ()
  "Say which way the engine lays out this document's prose.
The answer is the engine's `direction' service — the same one an imported file
is opened with — so Emacs and the window cannot disagree about a document."
  (interactive)
  (let ((dir (alist-get 'dir (ksav-ask "direction" `((text . ,(ksav-doc--text)))))))
    (message "Ksav: this document reads %s"
             (if (equal dir "rtl") "right to left" "left to right"))))

(defun ksav-doc--buttons (buffer heading rows)
  "Show ROWS in BUFFER under HEADING, each a button that jumps into the source.
ROWS are alists carrying `from' (a UTF-16 offset), `label' and `indent'."
  (let ((source (current-buffer))
        (text (ksav-doc--text)))
    (with-current-buffer (get-buffer-create buffer)
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert heading "\n\n")
        (dolist (row rows)
          ;; Bound afresh inside the loop: `dolist' mutates its own variable,
          ;; and a closure over that one would send every button to the last
          ;; row of the list.
          (let ((at (alist-get 'from row)))
            (insert (make-string (* 2 (or (alist-get 'indent row) 0)) ?\s))
            (insert-text-button
             (alist-get 'label row)
             'action (lambda (_)
                       (pop-to-buffer source)
                       (widen)
                       (goto-char (ksav-doc--position text at)))
             'help-echo "Go to this place")
            (insert "\n")))
        (goto-char (point-min))
        (special-mode))
      (display-buffer (current-buffer)))))

(defun ksav-outline ()
  "List the headings in this buffer, each a button to where it stands.
The rows are the engine's `outline' service: the headings, the document's
title and a numbered siman, with the level each prints at."
  (interactive)
  (let* ((text (ksav-doc--text))
         (rows (alist-get 'rows (ksav-ask "outline" `((text . ,text)))))
         (shown (mapcar (lambda (row)
                          (list (cons 'from (alist-get 'from row))
                                (cons 'indent (max 0 (1- (or (alist-get 'level row) 1))))
                                (cons 'label (or (alist-get 'title row) ""))))
                        rows)))
    (ksav-doc--buttons "*ksav outline*"
                       (format "%d heading%s in %s"
                               (length rows) (if (= (length rows) 1) "" "s")
                               (buffer-name))
                       shown)))

(defun ksav-marks ()
  "List every inline mark in this buffer, each a button to it.
A mark is a command an export collects — a citation, a reference — with the
words it contributes to the collected list, which is what the engine's `marks'
service answers."
  (interactive)
  (let* ((text (ksav-doc--text))
         (rows (alist-get 'marks (ksav-ask "marks" `((text . ,text)))))
         (shown (mapcar (lambda (row)
                          (list (cons 'from (alist-get 'from row))
                                (cons 'label (format "%s: %s"
                                                     (or (alist-get 'cls row) "")
                                                     (or (alist-get 'text row) "")))))
                        rows)))
    (ksav-doc--buttons "*ksav marks*"
                       (format "%d mark%s in %s"
                               (length rows) (if (= (length rows) 1) "" "s")
                               (buffer-name))
                       shown)))

(defun ksav-numbering ()
  "List the numbered items in this buffer with the numeral each should carry.
Items whose written numeral is not the one the series wants are the ones worth
seeing: the engine's `numbering' service counts every series and its restarts."
  (interactive)
  (let* ((text (ksav-doc--text))
         (rows (alist-get 'sequence (ksav-ask "numbering" `((text . ,text)))))
         (wrong (seq-count (lambda (row)
                             (not (equal (alist-get 'written row)
                                         (alist-get 'wanted row))))
                           rows))
         (shown (mapcar (lambda (row)
                          (list (cons 'from (alist-get 'from row))
                                (cons 'label (format "%s%s  (%s)"
                                                     (or (alist-get 'written row) "")
                                                     (if (equal (alist-get 'written row)
                                                                (alist-get 'wanted row))
                                                         ""
                                                       (format " → %s" (alist-get 'wanted row)))
                                                     (or (alist-get 'name row) "")))))
                        rows)))
    (ksav-doc--buttons "*ksav numbering*"
                       (format "%d numbered item%s, %d written differently from what the series wants"
                               (length rows) (if (= (length rows) 1) "" "s")
                               wrong)
                       shown)))

(defun ksav-deferred ()
  "List the deferred notes in this buffer: each marker and the body it names.
A deferred note is a marker (`#הערה_בשם') and a body somewhere else,
namely `#גוף_הערה'; the engine's `deferred' service pairs them."
  (interactive)
  (let* ((text (ksav-doc--text))
         (answer (ksav-ask "deferred" `((text . ,text) (op . "scan"))))
         (refs (alist-get 'refs answer))
         (defs (alist-get 'defs answer))
         (shown (append
                 (mapcar (lambda (ref)
                           (list (cons 'from (alist-get 'from ref))
                                 (cons 'label (format "marker ✦ %s" (or (alist-get 'name ref) "")))))
                         refs)
                 (mapcar (lambda (def)
                           (list (cons 'from (alist-get 'from def))
                                 (cons 'label (format "body   ✧ %s" (or (alist-get 'name def) "")))))
                         defs))))
    (ksav-doc--buttons "*ksav deferred*"
                       (format "%d deferred marker%s, %d bod%s in %s"
                               (length refs) (if (= (length refs) 1) "" "s")
                               (length defs) (if (= (length defs) 1) "y" "ies")
                               (buffer-name))
                       shown)))

(defun ksav-tags ()
  "Say which command the caret is inside, and where that command's body reaches.
Asked of the engine's `tags' service — innermost first — because the answer is
a frame of the same scan the editor marks up."
  (interactive)
  (let* ((text (ksav-doc--text))
         (pos (ksav-doc--offset text (point)))
         (tag (alist-get 'tag (ksav-ask "tags" `((text . ,text) (pos . ,pos) (op . "containing"))))))
    (if (null tag)
        (message "Ksav: the caret is not inside a command")
      (let ((body (alist-get 'body tag)))
        (message "Ksav: inside #%s%s, body %d–%d"
                 (alist-get 'name tag)
                 (if (eq (alist-get 'closed tag) :false) " (unclosed)" "")
                 (or (alist-get 'from body) 0)
                 (or (alist-get 'to body) 0))))))

(defun ksav-styles ()
  "List the paragraph styles this document declares, each a button to it.
A custom style is a `#let' the document writes with `עיצוב'; the engine's
`styles' service reads them off the same scan the palette uses."
  (interactive)
  (let* ((text (ksav-doc--text))
         (rows (alist-get 'styles (ksav-ask "styles" `((text . ,text) (op . "customs")))))
         (shown (mapcar (lambda (row)
                          (list (cons 'from (or (alist-get 'from row) 0))
                                (cons 'label (format "%s(%s)"
                                                     (or (alist-get 'name row) "")
                                                     (or (alist-get 'param row) "")))))
                        rows)))
    (ksav-doc--buttons "*ksav styles*"
                       (format "%d custom style%s in %s"
                               (length rows) (if (= (length rows) 1) "" "s")
                               (buffer-name))
                       shown)))

(defun ksav-validity ()
  "Say whether the page setup this document carries is one the engine accepts.
A `.ksav' file that states its own page setup is wrapped, and the wrapper is
what the engine reads; a plain document has none and is asking about the
shipped defaults.  The refusals are the engine's own words."
  (interactive)
  (let* ((config (and (boundp 'ksav--container)
                      ksav--container
                      (alist-get 'config ksav--container)))
         ;; An empty alist encodes as `null', and the engine refuses a `setup'
         ;; that is not an object; a hash table encodes as `{}'.
         (setup (if config
                    (mapcar (lambda (pair)
                              (cons (car pair)
                                    (ksav--for-json-encode (cdr pair))))
                            config)
                  (make-hash-table :test 'equal)))
         (answer (ksav-ask "validity" `((setup . ,setup))))
         (refusals (append (alist-get 'refusals answer)
                           (alist-get 'spec_refusals answer))))
    (cond
     ((and (eq t (alist-get 'valid answer)) (null refusals))
      (message "Ksav: the page setup is one the engine accepts"))
     (t
      (dolist (refusal refusals)
        (message "Ksav: %s asked for %s, using %s"
                 (alist-get 'key refusal)
                 (alist-get 'asked refusal)
                 (alist-get 'used refusal)))
      (message "Ksav: the engine refuses this page setup (%d refusal%s)"
               (length refusals) (if (= (length refusals) 1) "" "s"))))))

(defun ksav-heal-brackets ()
  "Close the brackets this buffer has left open, if it has any.
The engine's `brackets' service does the healing and says what was wrong; the
buffer is only replaced when the healed text differs from what is in it."
  (interactive)
  (let* ((text (ksav-doc--text))
         (answer (ksav-ask "brackets" `((text . ,text) (op . "analyze"))))
         (problems (alist-get 'problems answer))
         (healed (alist-get 'healed answer)))
    (cond
     ((null problems) (message "Ksav: the brackets in this buffer balance"))
     ((and (stringp healed) (not (string= healed text)))
      (ksav-doc--replace healed 0)
      (message "Ksav: closed %d bracket problem%s" (length problems)
               (if (= (length problems) 1) "" "s")))
     (t (message "Ksav: %d bracket problem%s, and no healed text came back"
                 (length problems) (if (= (length problems) 1) "" "s"))))))

(defun ksav-promote-heading ()
  "Move the heading at the caret up one level.
The engine's `headingedit' service writes the edit — the same one the window's
promote command makes — so the two cannot disagree about what a level is."
  (interactive)
  (ksav-doc--heading-edit "promote"))

(defun ksav-demote-heading ()
  "Move the heading at the caret down one level."
  (interactive)
  (ksav-doc--heading-edit "demote"))

(defun ksav-doc--heading-edit (op)
  "Ask the engine for the heading edit OP at the caret, and apply it."
  (let* ((text (ksav-doc--text))
         (pos (ksav-doc--offset text (point)))
         (answer (ksav-ask "headingedit" `((text . ,text) (pos . ,pos) (op . ,op)))))
    (if (ksav-doc--apply answer text)
        (message "Ksav: heading %sed" op)
      (message "Ksav: there is no heading at the caret to %s" op))))

(defun ksav-narrow-to-notes ()
  "Narrow this buffer to the notes it carries, and say whose they are.
The scope is the engine's `narrowing' service: the body ranges of the notes a
notes view would show, so the narrowed buffer is that view's subject."
  (interactive)
  (let* ((text (ksav-doc--text))
         (span (alist-get 'span (ksav-ask "narrowing" `((text . ,text) (op . "notes")))))
         (pieces (alist-get 'pieces span)))
    (cond
     ((null pieces) (message "Ksav: this document has no notes to narrow to"))
     (t
      (goto-char (ksav-doc--position text (alist-get 'from (car pieces))))
      (let ((start (point)))
        (goto-char (ksav-doc--position text (alist-get 'to (car (last pieces)))))
        (narrow-to-region start (point))
        (goto-char (point-min))
        (message "Ksav: narrowed to %d note%s — C-x n w widens"
                 (length pieces) (if (= (length pieces) 1) "" "s")))))))

(defun ksav-structure-at-point ()
  "Say which structure the caret is in, and where it stands in it.
A list, a table, a note or a heading, with the row and column the engine's
`structure' service puts the caret at."
  (interactive)
  (let* ((text (ksav-doc--text))
         (pos (ksav-doc--offset text (point)))
         (answer (ksav-ask "structure" `((text . ,text) (pos . ,pos) (op . "at"))))
         (structure (alist-get 'structure answer))
         (where (alist-get 'where answer)))
    (if (null structure)
        (message "Ksav: the caret is not in a list, table, note or heading")
      (message "Ksav: in a %s%s"
               structure
               (if (null where) ""
                 (format " (%s %s of %s, %s %s of %s)"
                         "row" (alist-get 'row where) (alist-get 'rows where)
                         "col" (alist-get 'col where) (alist-get 'cols where)))))))

(defun ksav-noteflow ()
  "Say which note the caret is in, and what the engine knows about it.
Asked of the engine's `noteflow' service: the note around the caret or its
body, its depth, its series and whether its body is here or at a marker."
  (interactive)
  (let* ((text (ksav-doc--text))
         (pos (ksav-doc--offset text (point)))
         (note (alist-get 'note (ksav-ask "noteflow" `((text . ,text) (pos . ,pos) (op . "at"))))))
    (if (null note)
        (message "Ksav: the caret is not in a note")
      (message "Ksav: %s, depth %s, %s%s"
               (or (alist-get 'command note) "note")
               (or (alist-get 'depth note) 0)
               (if (eq t (alist-get 'hasBody note)) "with a body here" "no body here")
               (if (eq t (alist-get 'deferred note)) ", deferred" "")))))

;;;; ----------------------------------------------------- converting the text

(defun ksav-format-to (format)
  "Write this buffer out in FORMAT and show it, without touching the buffer.
FORMAT is one of `org', `markdown' or `plaintext' — the engine's `format'
service, which is where the view's exports come from too.  What the conversion
could not keep is said in the echo area, not swallowed."
  (interactive
   (list (completing-read "Format: " '("org" "markdown" "plaintext") nil t)))
  (let* ((text (ksav-doc--text))
         (answer (ksav-ask "format" `((from . "ksav") (to . ,format) (text . ,text))))
         (out (alist-get 'text answer))
         ;; Export answers carry `warnings' as (feature . detail) pairs; a
         ;; `dropped' field belongs to the import direction and is kept as a
         ;; fallback only.
         (dropped (append (alist-get 'warnings answer)
                          (alist-get 'dropped answer))))
    (unless (stringp out)
      (error "Ksav: the engine converted nothing"))
    (with-current-buffer (get-buffer-create "*ksav export*")
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert out)
        (goto-char (point-min))
        (special-mode))
      (display-buffer (current-buffer)))
    (when dropped
      (message "Ksav: %d thing%s the %s form has no place for: %s"
               (length dropped) (if (= (length dropped) 1) "" "s")
               format
               (mapconcat (lambda (thing)
                            (if (stringp thing)
                                thing
                              (let ((feature (alist-get 'feature thing))
                                    (detail (alist-get 'detail thing)))
                                (cond
                                 ((and feature detail) (format "%s (%s)" feature detail))
                                 ((or feature detail) (or feature detail))
                                 (t "")))))
                          dropped ", ")))))

;;;; -------------------------------------------------------- the editing rules

(defun ksav-list-edit (op)
  "Ask the engine's `listedit' service what OP does to the list at the caret.
OP is one of the list operations — `add' to put another item beside this one,
`split', `delete', `indent', `outdent', `move' — and the buffer takes the edit
the engine answers with."
  (interactive
   (list (completing-read "List operation: "
                          '("add" "split" "delete" "break" "para" "indent" "outdent"
                            "move" "set-kind" "make")
                          nil t)))
  (let* ((text (ksav-doc--text))
         (pos (ksav-doc--offset text (point)))
         (answer (ksav-ask "listedit" `((text . ,text) (pos . ,pos) (op . ,op)))))
    (unless (ksav-doc--apply answer text)
      (message "Ksav: %s did nothing — the caret is not in a list" op))))

(defun ksav-table-edit (op)
  "Ask the engine's `tableedit' service what OP does to the table at the caret.
The structural operations — inserting and deleting a row or a column, the
header row, the column widths — and the buffer takes the edit it answers with."
  (interactive
   (list (completing-read "Table operation: "
                          '("insert-row" "delete-row" "insert-column" "delete-column"
                            "toggle-header" "delete" "equal-columns" "auto-columns")
                          nil t)))
  (let* ((text (ksav-doc--text))
         (pos (ksav-doc--offset text (point)))
         ;; `insert-row' and `insert-column' insert after `index', and the
         ;; engine's default is 0 — so without this the row went after the
         ;; first row and the column after the first column, wherever the caret
         ;; was. Ask where the caret is first, and hand that row or column over.
         (index (when (member op '("insert-row" "insert-column"))
                  (let ((at (ksav-ask "tableedit" `((text . ,text) (pos . ,pos) (op . "at")))))
                    (let ((where (if (equal op "insert-row")
                                     (alist-get 'row at)
                                   (alist-get 'col at))))
                      (and (integerp where) where)))))
         (answer (ksav-ask "tableedit"
                           `((text . ,text) (pos . ,pos) (op . ,op)
                             ,@(if index `((index . ,index)) nil)))))
    (unless (ksav-doc--apply answer text)
      (message "Ksav: %s did nothing — the caret is not in a table" op))))

(defun ksav-command-edit (op)
  "Ask the engine's `commandedit' service for OP over the region or the caret.
`unwrap' keeps a command's body and drops the call around it; `remove' deletes
the construct at the caret; `hide-lines' comments the lines out; `fold' folds
them; `add-contents' writes a table of contents after the title."
  (interactive
   (list (completing-read "Command operation: "
                          '("unwrap" "remove" "hide-lines" "fold" "add-contents"
                            "select" "entity-at")
                          nil t)))
  (let* ((text (ksav-doc--text))
         (from (ksav-doc--offset text (if (use-region-p) (region-beginning) (point))))
         (to (ksav-doc--offset text (if (use-region-p) (region-end) (point))))
         (answer (ksav-ask "commandedit" `((text . ,text) (from . ,from) (to . ,to) (op . ,op)))))
    (cond
     ((ksav-doc--apply answer text) nil)
     ((alist-get 'node answer)
      (let ((node (alist-get 'node answer)))
        (message "Ksav: the caret is in #%s" (or (alist-get 'name node) "…"))))
     (t (message "Ksav: %s found nothing at the caret" op)))))

(defun ksav-insert-snippet (snippet)
  "Put SNIPPET into the document as the engine's `insertedit' service plans it.
The plan is the rule an insertion follows: the `|' is where the caret lands,
a command inside a heading or a list body is written the way that context
wants, and a numbered series continues where the last one stopped.  A region
is replaced when one is active."
  (interactive "sSnippet: ")
  (ksav-doc--insert-plan snippet))

(provide 'ksav-doc)
;;; ksav-doc.el ends here
