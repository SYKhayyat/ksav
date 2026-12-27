;;; ksav-tests.el --- Tests for ksav.el  -*- lexical-binding: t; -*-

;; SPDX-License-Identifier: MIT OR Apache-2.0

;;; Commentary:

;; Run them:
;;
;;   emacs -Q --batch -L . -l ksav.el -l ksav-tests.el \
;;         -f ert-run-tests-batch-and-exit
;;
;; Two halves, and the split is the point.
;;
;; Everything up to `ksav-live-' runs with no engine: the service table, the
;; mode, the syntax, the insertion convention, and how a refusal is read.  Those
;; are this package's own decisions and they must be checkable from a plain
;; checkout with nothing running.
;;
;; The `ksav-live-' tests need a `ksav' binary on `exec-path' and are guarded on
;; finding one.  That guard is a real skip and is declared as one — `KSAV_EMACS_LIVE=1'
;; makes the absence an *error* instead, and CI sets it, so the half of this
;; file that proves the package actually talks to the engine cannot quietly stop
;; running on the machine whose whole job is to run it.

;;; Code:

(require 'ert)
;; `cl-some' below. Required rather than left to an autoload, for the reason
;; `string-replace' is not used in `ksav.el': what happens to be loaded on the
;; Emacs a thing was written on is not what is loaded on the oldest one it
;; claims to support.
(require 'cl-lib)
(require 'ksav)

;;;; ------------------------------------------------------------- the registry

(ert-deftest ksav-services-are-the-engines ()
  "The generated table is populated and every row is well formed."
  (should (> (length ksav-services) 5))
  (dolist (row ksav-services)
    (should (= 4 (length row)))
    (should (stringp (nth 0 row)))
    (should (member (nth 1 row) '("GET" "POST")))
    (should (string-prefix-p "/" (nth 2 row)))
    ;; The engine keeps the path and the name the same word, and asserts it in
    ;; `services.rs'.  Checked here too: this client builds a URL out of one and
    ;; names the service by the other.
    (should (string= (nth 2 row) (concat "/" (nth 0 row))))))

(ert-deftest ksav-services-every-name-is-answered-once ()
  (let ((names (mapcar #'car ksav-services)))
    (should (= (length names) (length (delete-dups (copy-sequence names)))))))

(ert-deftest ksav-service-lookups ()
  (should (string= "/compile" (ksav-service-path "compile")))
  (should (string= "POST" (ksav-service-method "compile")))
  (should (string= "GET" (ksav-service-method "commands")))
  ;; The services that need the installed application say so, which is how this
  ;; client tells "cannot" from "went wrong".
  (should (ksav-service-native-p "inbox"))
  (should-not (ksav-service-native-p "compile")))

(ert-deftest ksav-a-service-nobody-answers-is-an-error ()
  "A typo in elisp is an error at the call, not a URL of nil and a 404."
  (should-error (ksav-service-path "nonesuch")))

(ert-deftest ksav-utf16-offsets-become-positions ()
  "The engine's offsets are JavaScript's, and a character past the BMP is two.

`ksav-notes' jumps by them, so an offset after 𝔸 must land after 𝔸, and one in
a document with no such character must cost no table."
  (let ((plain (ksav--utf16-positions "אב#הערה")))
    (should (= (funcall plain 0) 1))
    (should (= (funcall plain 2) 3)))
  (let ((wide (ksav--utf16-positions "𝔸#הערה[ב]")))
    (should (= (funcall wide 0) 1))
    (should (= (funcall wide 2) 2))
    (should (= (funcall wide 3) 3))
    ;; The end of the text, as `length' gives it.
    (should (= (funcall wide 10) 10))))

(ert-deftest ksav-every-service-has-a-door ()
  "Every service in the registry is asked for somewhere in this package.

The claim the whole of this package's last revision failed: it reached three of
sixteen services, and a reader had no way to tell a thing Ksav cannot do from a
thing Emacs was never taught to ask for.  `app/test/emacs.test.mjs' makes the
same check by reading the source, which is the half that can run with no Emacs;
this one is made from inside a loaded package, where a name is a name rather
than a match in a file."
  (let ((asked (ksav-tests--services-asked-for)))
    (dolist (row ksav-services)
      (should (member (car row) asked)))))

(defun ksav-tests--services-asked-for ()
  "Every service name this package passes to `ksav-call' or `ksav-ask'.

Read out of the sources rather than out of the loaded functions, because a
service name in elisp is a literal string inside a compiled body and there is
no supported way to ask a function what strings it holds."
  (let ((here (or (and load-file-name (file-name-directory load-file-name))
                  default-directory))
        (found '()))
    (dolist (file (directory-files here t "\\`ksav.*\\.el\\'") found)
      (unless (string-match-p "ksav-tests\\.el\\'" file)
        (with-temp-buffer
          (insert-file-contents file)
          (goto-char (point-min))
          (while (re-search-forward "(ksav-\\(?:call\\|ask\\) +\"\\([^\"]+\\)\"" nil t)
            (push (match-string 1) found)))))))

(ert-deftest ksav-a-refusal-from-a-service-that-needs-the-machine-is-not-a-fault ()
  "The registry's fourth column, finally read by something.

Emacs already has the two signals this distinction needs: a `user-error' is a
state the reader is in and prints one line, an `error' is a fault and offers a
backtrace.  A service that needs the installed application can be refused
because Girsa is not open — which is not a bug in a typesetter, and used to be
reported as one."
  (cl-letf (((symbol-function 'ksav-call)
             (lambda (&rest _) '((ok . nil) (error . "Girsa is not open")))))
    ;; `inbox' needs the machine…
    (should-error (ksav-ask "inbox" nil) :type 'user-error)
    ;; …and `compile' does not, so a refusal from it is a fault.
    (should-error (ksav-ask "compile" nil) :type 'error :exclude-subtypes t))
  ;; And an answer that is not a refusal comes straight back.
  (cl-letf (((symbol-function 'ksav-call) (lambda (&rest _) '((ok . t) (told . t)))))
    (should (eq t (alist-get 'told (ksav-ask "saved-here" nil))))))

(ert-deftest ksav-inbox-reads-the-arrivals-under-their-own-name ()
  "The inbox answer is an envelope whose `inbox' field holds the arrivals.
The service wraps the drained rows in the envelope since the wire took one
shape per service; reading the envelope itself as a list of sources inserted
nothing and reported zero sources from Girsa."
  (with-temp-buffer
    (cl-letf (((symbol-function 'ksav-ask)
               (lambda (&rest _)
                 '((ok . t)
                   (inbox . (((markup . "#הדגשה[א]") (reference . "x"))
                             ((markup . "ב"))))))))
      (ksav-inbox))
    (should (equal (buffer-string) "#הדגשה[א]ב"))))

;;;; ------------------------------------------------------------------- git

(ert-deftest ksav-git-operations-are-the-engines ()
  (should (> (length ksav-git-operations) 10))
  (should (member "status" ksav-git-operations))
  (should (ksav-git-operation-p "commit"))
  (should-not (ksav-git-operation-p "rebase")))

(ert-deftest ksav-git-every-operation-says-what-it-wants ()
  "The one hand-written table in this package, held to a generated one.

`ksav-git-arguments' cannot be generated — the engine publishes the list of
operations and not what each of them reads off the request — so it is checked
instead.  An operation added in Rust and not given a row here would otherwise be
offered by `ksav-git' and then refused for want of an argument nobody was asked
for."
  (dolist (op ksav-git-operations)
    (should (assoc op ksav-git-arguments))
    (dolist (arg (cdr (assoc op ksav-git-arguments)))
      ;; Every argument has a prompt, or `ksav-git' would ask for it with nil.
      (should (stringp (cdr (assoc arg ksav-git-prompts))))))
  ;; And nothing in the table is an operation the engine does not have.
  (dolist (row ksav-git-arguments)
    (should (member (car row) ksav-git-operations)))
  ;; Every flag is an argument something actually asks for.
  (dolist (flag ksav-git-flags)
    (should (cl-some (lambda (row) (member flag (cdr row))) ksav-git-arguments))))

(ert-deftest ksav-git-refuses-an-operation-the-engine-does-not-have ()
  (should-error (ksav-git--call "rebase")))

(ert-deftest ksav-git-reads-an-answer-of-any-shape ()
  "One reader for eighteen answers, so a new operation prints something useful
on the day it arrives rather than nothing."
  (let ((lines (ksav-git--lines
                '((ok . t) (git . "2.43.0") (root . "/tmp/sefer") (branch . "main")
                  (ahead . 2) (behind . 0)
                  (who . ((name . "A Writer") (email . "a@example.com")))
                  (this . ((tracked . t) (staged . ".") (worktree . "M")))
                  (commits . (((short . "abc1234") (author . "A Writer")
                               (subject . "A first siman"))))
                  (said . "Everything up-to-date")))))
    (should (cl-some (lambda (l) (string-match-p "git 2\\.43\\.0" l)) lines))
    (should (cl-some (lambda (l) (string-match-p "2 to push" l)) lines))
    (should (cl-some (lambda (l) (string-match-p "A first siman" l)) lines))
    ;; git's own words, never rephrased.
    (should (cl-some (lambda (l) (string-match-p "Everything up-to-date" l)) lines))))

;;;; ------------------------------------------------------------------ the mode

(ert-deftest ksav-mode-is-hebrew-first ()
  (with-temp-buffer
    (ksav-mode)
    (should (eq bidi-paragraph-direction 'right-to-left))
    (should (string= comment-start "// "))))

(ert-deftest ksav-mode-treats-hebrew-as-letters ()
  "Without this every `\\w' regexp and every word motion stops at the first
Hebrew letter — in a Hebrew-first editor."
  (with-temp-buffer
    (ksav-mode)
    (insert "ברכות")
    (goto-char (point-min))
    (forward-word)
    (should (= (point) (point-max)))))

(ert-deftest ksav-mode-knows-a-command-when-it-sees-one ()
  (with-temp-buffer
    (ksav-mode)
    (insert "#כותרת1[פרק ראשון]\n#bold[strong]\n")
    (goto-char (point-min))
    (should (re-search-forward ksav-command-regexp nil t))
    (should (string= (match-string 1) "כותרת1"))
    (should (re-search-forward ksav-command-regexp nil t))
    (should (string= (match-string 1) "bold"))))

(ert-deftest ksav-mode-colours-a-command ()
  (with-temp-buffer
    (ksav-mode)
    (insert "שלום #הדגשה[חזק]\n")
    (font-lock-ensure)
    (goto-char (point-min))
    (search-forward "הדגשה")
    (should (eq 'font-lock-keyword-face
                (get-text-property (1- (point)) 'face)))))

(ert-deftest ksav-mode-opens-a-ksav-file ()
  (should (eq 'ksav-mode (cdr (assoc "\\.ksav\\'" auto-mode-alist)))))

;;;; ------------------------------------------------ the two forms of a .ksav
;;
;; A `.ksav' is plain text when it can be and JSON when it cannot, and for the
;; whole life of the format only the browser knew that.  This package showed the
;; writer their own wrapper and compiled it as prose.  The engine's half of the
;; answer is `engine/src/docfile.rs', held to `docs.ts' by an oracle; this half
;; has to survive a round trip, which is a claim the oracle cannot make.

(defconst ksav-tests--wrapped
  (concat "{\"format\":\"ksav-document\",\"version\":1,\"title\":\"kuntres\","
          "\"body\":\"#כותרת1[פרק א]\\n\\nשלום.\\n\","
          "\"assets\":[{\"name\":\"logo.png\",\"data\":\"aGk=\",\"kind\":\"image\"}],"
          "\"config\":{\"size_pt\":13.5,\"two_sided\":false,\"keywords\":[]}}")
  "A document in the wrapped form, carrying everything that makes it one.
The `false' and the empty array are not decoration: reading JSON false as nil
and writing it back gives `null', which is how a two-sided document would
quietly stop being one.")

(defun ksav-tests--read-container (text)
  "Stand in for the engine's `docfile' read service in the offline half.
The engine strips a leading BOM before reading the wrapper, so this does too."
  (let ((clean (string-remove-prefix "\uFEFF" text)))
    (let ((trimmed (string-trim-left clean)))
      (if (and (string-prefix-p "{" trimmed)
               (let ((v (ignore-errors (json-parse-string clean :object-type 'alist))))
                 (and (listp v) (equal (alist-get 'format v) "ksav-document")
                      v)))
        (let* ((v (json-parse-string clean :object-type 'alist))
               (custom (or (alist-get 'customCommands v) ""))
               (trimmed-custom (string-trim custom))
               (names nil)
               (at 0))
          (while (string-match "\\(?:#\\)?let[ \t]+\\([[:alnum:]_]+\\)" trimmed-custom at)
            (push (match-string 1 trimmed-custom) names)
            (setq at (match-end 0)))
          `((wrapped . t)
            (raw . ,text)
            (body . ,(or (alist-get 'body v) ""))
            (customCommands . ,custom)
            (config . ,(alist-get 'config v))
            (assets . ,(alist-get 'assets v))
            (preambleNames . ,(nreverse names))
            (preambleLines . ,(if (string-empty-p trimmed-custom) 0
                                (length (split-string trimmed-custom "\n"))))))
        `((wrapped . :false) (body . ,text))))))

(defun ksav-tests--write-container (container body)
  "Stand in for the engine's `docfile' write service in the offline half."
  (let* ((out (copy-alist (json-parse-string (alist-get 'raw container) :object-type 'alist))))
    (setf (alist-get 'body out) body)
    (json-serialize out)))

(defun ksav-tests--in-a-file (text body)
  "Visit a real `.ksav' holding TEXT, in `ksav-mode', and call BODY.
A real file rather than a temp buffer, because unwrapping happens on the way in
and wrapping happens on the way out, and neither is reachable without one."
  (cl-letf (((symbol-function 'ksav--docfile-read) #'ksav-tests--read-container)
            ((symbol-function 'ksav--docfile-write) #'ksav-tests--write-container))
    (let ((file (make-temp-file "ksav-form-" nil ".ksav")))
      (unwind-protect
          (progn
            (let ((coding-system-for-write 'utf-8-unix))
              (write-region text nil file nil 'silent))
            (with-current-buffer (find-file-noselect file)
              (unwind-protect (funcall body file)
                (set-buffer-modified-p nil)
                (kill-buffer))))
        (ignore-errors (delete-file file))))))

(ert-deftest ksav-mode-shows-the-document-not-its-wrapper ()
  "The finding, stated as a test: the writer edits the sefer, not the JSON."
  (ksav-tests--in-a-file
   ksav-tests--wrapped
   (lambda (_file)
     (should (equal (buffer-string) "#כותרת1[פרק א]\n\nשלום.\n"))
     (should-not (string-match-p "ksav-document" (buffer-string)))
     (should ksav--container)
     ;; Opening a file is not an edit, and undo must not restore the wrapper.
     (should-not (buffer-modified-p))
     (should-not buffer-undo-list))))

(ert-deftest ksav-mode-leaves-a-plain-document-alone ()
  "Most seforim are bare text, and nothing above may touch them."
  (let ((text "#כותרת1[פרק א]\n\nשלום.\n"))
    (ksav-tests--in-a-file
     text
     (lambda (file)
       (should (equal (buffer-string) text))
       (should-not ksav--container)
       (goto-char (point-max))
       (insert "עוד שורה.\n")
       (save-buffer)
       (should (equal (with-temp-buffer
                        (let ((coding-system-for-read 'utf-8))
                          (insert-file-contents file))
                        (buffer-string))
                      (concat text "עוד שורה.\n")))))))

(ert-deftest ksav-mode-unwraps-a-wrapper-that-starts-with-a-bom ()
  "A wrapped document saved with a UTF-8 signature still opens as its body.
The engine's docfile reader strips the BOM before it looks for the magic, so
`ksav--unwrap' has to strip it before deciding whether to ask the engine at all."
  (cl-letf (((symbol-function 'ksav--docfile-read) #'ksav-tests--read-container))
    (with-temp-buffer
      (insert (concat "\uFEFF" ksav-tests--wrapped))
      (ksav-mode)
      (should (equal (buffer-string) "#כותרת1[פרק א]\n\nשלום.\n"))
      (should ksav--container))))

(ert-deftest ksav-mode-asks-the-engine-only-for-text-that-opens-with-a-brace ()
  "A plain-text `.ksav' opens without calling the engine at all.
Most seforim are bare text, and the engine has nothing to say about one: it is
the magic inside the JSON that decides what a wrapper is, so the client only
has to know that text not opening with a brace cannot be one."
  (let ((asked 0))
    (cl-letf (((symbol-function 'ksav--docfile-read)
               (lambda (text)
                 (setq asked (1+ asked))
                 `((wrapped . :false) (body . ,text)))))
      (let ((visit (lambda (text expected-asks)
                     (setq asked 0)
                     (let ((file (make-temp-file "ksav-brace-" nil ".ksav")))
                       (unwind-protect
                           (progn
                             (let ((coding-system-for-write 'utf-8-unix))
                               (write-region text nil file nil 'silent))
                             (with-current-buffer (find-file-noselect file)
                               (unwind-protect
                                   (progn
                                     (should (eq major-mode 'ksav-mode))
                                     (should (equal (buffer-string) text))
                                     (should (= asked expected-asks)))
                                 (set-buffer-modified-p nil)
                                 (kill-buffer))))
                         (ignore-errors (delete-file file)))))))
        (funcall visit "#כותרת1[פרק א]\n\nשלום.\n" 0)
        ;; A brace is not a wrapper, and the client does not decide that
        ;; either: prose that opens with one goes to the engine, which reads
        ;; the magic and leaves it alone.
        (funcall visit "{ this is prose }\n" 1)
        ;; A wrapper the last save pretty-printed opens with whitespace.
        (funcall visit "\n\n  {\"format\":\"ksav-document\",\"body\":\"x\"}" 1)))))

(ert-deftest ksav-mode-puts-the-document-back-in-its-wrapper ()
  "Saving must not cost the sefer its pictures, its page setup, or its title."
  (ksav-tests--in-a-file
   ksav-tests--wrapped
   (lambda (file)
     (goto-char (point-max))
     (insert "עוד שורה.\n")
     (save-buffer)
     (let* ((on-disk (with-temp-buffer
                       (let ((coding-system-for-read 'utf-8))
                         (insert-file-contents file))
                       (buffer-string)))
            (v (json-parse-string on-disk :object-type 'alist)))
       (should (equal (alist-get 'format v) "ksav-document"))
       (should (equal (alist-get 'body v) "#כותרת1[פרק א]\n\nשלום.\nעוד שורה.\n"))
       (should (equal (alist-get 'title v) "kuntres"))
       (should (= 1 (length (alist-get 'assets v))))
       ;; The two lossy ones.  `false' must still be false and not null, and an
       ;; empty array must still be an array.
       (let ((config (alist-get 'config v)))
         (should (eq (alist-get 'two_sided config) :false))
         (should (equal (alist-get 'keywords config) []))
         (should (= (alist-get 'size_pt config) 13.5)))))))

(ert-deftest ksav-mode-round-trips-a-wrapper-it-does-not-understand ()
  "A field from a later version travels through untouched.
The container is kept whole rather than rebuilt, so a writer on an older Emacs
package cannot strip a document by opening and saving it."
  (ksav-tests--in-a-file
   "{\"format\":\"ksav-document\",\"body\":\"x\",\"somethingNew\":{\"a\":[1,2]}}"
   (lambda (file)
     (should (equal (buffer-string) "x"))
     (set-buffer-modified-p t)
     (save-buffer)
     (let* ((v (with-temp-buffer
                 (let ((coding-system-for-read 'utf-8))
                   (insert-file-contents file))
                 (json-parse-string (buffer-string) :object-type 'alist))))
       (should (equal (alist-get 'a (alist-get 'somethingNew v)) [1 2]))))))

(ert-deftest ksav-request-carries-what-the-document-carries ()
  "Six call sites sent the buffer text and nothing else.

Page setup at the root of the request, which is where `DocConfig::from_json'
reads it; the assets split into the two lists a request has; and the document's
own commands in front of the body, or a document that defines one does not
compile at all."
  (ksav-tests--in-a-file
   (json-serialize
    '((format . "ksav-document") (version . 1)
      (body . "#דגש[שלום]\n")
      (customCommands . "#let דגש(x) = strong(x)")
      (assets . [((name . "logo.png") (data . "aGk=") (kind . "image"))
                 ((name . "s.ttf") (data . "aGk=") (kind . "font"))])
      (config . ((size_pt . 13.5) (two_sided . :false)))))
   (lambda (_file)
     (let ((request (ksav-request '((want_pdf . t)))))
       (should (equal (alist-get 'body request)
                      "#let דגש(x) = strong(x)\n\n#דגש[שלום]\n"))
       (should (= 2 (ksav--preamble-lines)))
       (should (= (alist-get 'size_pt request) 13.5))
       (should (eq t (alist-get 'want_pdf request)))
       (should (equal (alist-get 'name (car (alist-get 'assets request))) "logo.png"))
       (should (equal (alist-get 'name (car (alist-get 'fonts request))) "s.ttf"))
       ;; The one that would have been silent.  `:false' handed to `json-encode'
       ;; encodes the keyword, `as_bool' declines it, and the document is laid
       ;; out single-sided with nothing said.
       (should (eq (alist-get 'two_sided request) json-false))
       (should (string-match-p "\"two_sided\":false"
                               (replace-regexp-in-string
                                " " "" (json-encode request))))))))

(ert-deftest ksav-request-of-a-plain-document-is-just-its-text ()
  "Most seforim carry nothing, and must send nothing extra."
  (with-temp-buffer
    (ksav-mode)
    (insert "שלום.\n")
    (let ((request (ksav-request)))
      (should (equal request '((body . "שלום.\n"))))
      (should (= 0 (ksav--preamble-lines))))))

(ert-deftest ksav-request-is-the-whole-document-even-when-narrowed ()
  "Narrowing, as `ksav-narrow-to-notes' does, must not send only the notes.
`buffer-substring-no-properties' respects the visible region, so compiling or
saving a narrowed buffer used to read only the narrowed part."
  (with-temp-buffer
    (ksav-mode)
    (insert "א\n#הערה[ב]\nג\n")
    (goto-char (point-min))
    (search-forward "ב")
    (narrow-to-region (line-beginning-position) (line-end-position))
    (should (equal (alist-get 'body (ksav-request)) "א\n#הערה[ב]\nג\n"))))

(ert-deftest ksav-saving-a-narrowed-buffer-keeps-the-whole-document ()
  "A narrowed buffer saves the whole body, not just what is visible."
  (ksav-tests--in-a-file
   ksav-tests--wrapped
   (lambda (file)
     (goto-char (point-min))
     (search-forward "#כותרת1")
     (narrow-to-region (line-beginning-position) (line-end-position))
     (set-buffer-modified-p t)
     (save-buffer)
     (widen)
     (let* ((on-disk (with-temp-buffer
                       (let ((coding-system-for-read 'utf-8))
                         (insert-file-contents file))
                       (buffer-string)))
            (v (json-parse-string on-disk :object-type 'alist)))
       (should (equal (alist-get 'body v) "#כותרת1[פרק א]\n\nשלום.\n"))))))

(ert-deftest ksav-a-diagnostic-names-the-writers-line ()
  "The engine counts lines in what it was sent, and says so.
A document with a two-line preamble in front of it reports line 5 for the
writer's line 3, and a line inside the preamble is not the writer's line at
all."
  (with-temp-buffer
    (ksav-mode)
    (should (= 3 (ksav--writers-line 3 nil)))
    (setq ksav--container '((format . "ksav-document")
                            (customCommands . "#let a(x) = x")))
    (should (= 2 (ksav--preamble-lines)))
    (should (= 3 (ksav--writers-line 5 nil)))
    ;; Inside the preamble: no line, rather than a line pointing at prose that
    ;; has nothing to do with it.
    (should-not (ksav--writers-line 1 nil))
    ;; An included document counts in its own file and is already the writer's.
    (should (= 5 (ksav--writers-line 5 "perek-b.ksav")))))

(ert-deftest ksav-mode-reads-a-brace-as-prose ()
  "Prose that opens with a brace is prose.  The magic decides, not the first
character."
  (dolist (text '("{ this is prose }"
                  "{\"format\":\"something-else\",\"body\":\"x\"}"
                  "{\"format\":\"ksav-document\",\"body\":\"trunc"))
    (ksav-tests--in-a-file
     text
     (lambda (_file)
       (should (equal (buffer-string) text))
       (should-not ksav--container)))))

;;;; ------------------------------------------------- the insertion convention

(defun ksav-tests--engine-insert-answer (snippet)
  "Stand in for the engine's `insertedit plan' over SNIPPET with a `|'.
The answer is the snippet without the marker and the UTF-16 caret where the
marker stood, which is the shape the engine answers for an ordinary splice."
  (let* ((at (string-match-p "|" snippet))
         (plain (if at
                    (concat (substring snippet 0 at)
                            (substring snippet (1+ at)))
                  snippet))
         (before (if at (substring snippet 0 at) plain)))
    `((ok . t)
      (result . ((kind . "edit")
                 (text . ,plain)
                 (cursor . ,(apply #'+ (mapcar (lambda (c) (if (> c #xFFFF) 2 1))
                                                before))))))))

(ert-deftest ksav-insert-template-leaves-point-in-the-hole ()
  "A command's `insert' is planned by the engine, not by elisp's own `|' reader."
  (with-temp-buffer
    (let ((asked nil))
      (cl-letf (((symbol-function 'ksav-ask)
                 (lambda (service payload)
                   (setq asked (list service payload))
                   (ksav-tests--engine-insert-answer (alist-get 'snippet payload)))))
        (ksav-insert-template "#הדגשה[|]"))
      (should (equal "insertedit" (car asked)))
      (should (equal "#הדגשה[|]" (alist-get 'snippet (cadr asked))))
      ;; The marker is gone and point is between the brackets.
      (should (string= "#הדגשה[]" (buffer-string)))
      (should (string= "]" (buffer-substring (point) (point-max)))))))

(ert-deftest ksav-insert-template-with-no-marker-lands-at-the-end ()
  (with-temp-buffer
    (cl-letf (((symbol-function 'ksav-ask)
               (lambda (_ payload)
                 (ksav-tests--engine-insert-answer (alist-get 'snippet payload)))))
      (ksav-insert-snippet "#קו_מפריד"))
    (should (string= "#קו_מפריד" (buffer-string)))
    (should (= (point) (point-max)))))

(ert-deftest ksav-insert-sends-utf16-offsets-with-hebrew-nikud-and-astral ()
  "The caret is sent as UTF-16, as the engine counts it.
A combining mark and a Hebrew letter are each one unit; a character outside the
BMP is two."
  (with-temp-buffer
    (insert "אָ 𝔸")
    (goto-char (point-max))
    (let ((payload nil))
      (cl-letf (((symbol-function 'ksav-ask)
                 (lambda (_ p)
                   (setq payload p)
                   '((ok . t) (result . ((kind . "edit") (text . "") (cursor . 0)))))))
        (ksav-insert-snippet "#x[|]"))
      ;; א 1, ָ 2, space 3, 𝔸 4–5 in UTF-16: offset is 5.
      (should (= 5 (alist-get 'pos payload)))
      (should (= 5 (alist-get 'to payload))))))

(ert-deftest ksav-insert-snippet-applies-a-rewrite-answer-whole ()
  "A rewrite is the whole document, and an edit is only the splice."
  (with-temp-buffer
    (insert "טקסט")
    (goto-char 3)
    (cl-letf (((symbol-function 'ksav-ask)
               (lambda (&rest _)
                 '((ok . t)
                   (result . ((kind . "rewrite")
                              (text . "שלום עולם")
                              (caret . 5)))))))
      (should (ksav-insert-snippet "#x")))
    (should (string= "שלום עולם" (buffer-string)))
    ;; UTF-16 caret 5 is after the fifth character of the new text.
    (should (= 6 (point)))))

(ert-deftest ksav-a-range-edit-from-a-command-operation-is-applied ()
  "A hide or a fold answers with a range at the root, not an `edit' object.
`ksav-doc--apply' read the range's text out of `edit', which is nil for
such an answer, so the branch that replaces a range was dead and a fold or
a hide silently changed nothing."
  (with-temp-buffer
    (ksav-mode)
    (insert "abc\ndef\n")
    (cl-letf (((symbol-function 'ksav-ask)
               (lambda (&rest _)
                 '((ok . t)
                   (text . "/* abc */")
                   (from . 0) (to . 3)
                   (select . (3 6))))))
      (ksav-command-edit "hide-block"))
    (should (equal (buffer-string) "/* abc */\ndef\n"))
    ;; `select' is in UTF-16 offsets of the new text: here the label `abc'.
    (should (= (point) 4))
    (should (= (mark) 7))))

(ert-deftest ksav-insert-snippet-does-not-apply-a-refusal ()
  (with-temp-buffer
    (insert "טקסט")
    (let ((said nil))
      (cl-letf (((symbol-function 'ksav-ask)
                 (lambda (&rest _)
                   '((ok . t) (result . ((kind . "refuse") (reason . "כאן אין רשימה"))))))
                ((symbol-function 'message)
                 (lambda (fmt &rest args) (setq said (apply #'format fmt args)))))
        (ksav-insert-snippet "#פריט"))
      (should (string= "טקסט" (buffer-string)))
      (should (string-match-p "כאן אין רשימה" said)))))

(ert-deftest ksav-a-table-insert-happens-at-the-caret-row-and-column ()
  "`tableedit' inserts after the `index' it is given, and the default is 0.
`ksav-table-edit' sent no index at all, so `insert-row' always inserted after
the first row and `insert-column' after the first column, wherever the caret
was. The caret's own row and column are asked of the engine and sent with the
operation."
  (dolist (pair '(("insert-row" . row) ("insert-column" . col)))
    (with-temp-buffer
      (insert "#טבלה(תא[א], תא[ב])")
      (goto-char (point-min))
      (let ((sent nil))
        (cl-letf (((symbol-function 'ksav-ask)
                   (lambda (_service payload)
                     (cond
                      ((equal (alist-get 'op payload) "at")
                       '((ok . t) (row . 2) (col . 1)))
                      (t
                       (setq sent payload)
                       '((ok . t) (edit . ((text . "x")))))))))
          (ksav-table-edit (car pair)))
        (should (= (if (eq (cdr pair) 'row) 2 1)
                   (alist-get 'index sent)))))))

;;;; ------------------------------------------------------------- refusals

(ert-deftest ksav-a-refusal-keeps-the-engines-own-words ()
  "Never rephrased: the engine's sentence is the one a reader can search for."
  (should (string= "Permission denied"
                   (ksav--refused '((ok . nil) (error . "Permission denied")))))
  (should-not (ksav--refused '((ok . t) (pages_svg . ()))))
  ;; `/commands' answers with a bare list and says nothing about itself; an
  ;; absent `ok' is not a refusal.
  (should-not (ksav--refused '(((he . "הדגשה"))))))

(ert-deftest ksav-a-document-that-did-not-compile-is-not-a-wordless-refusal ()
  "A failed compile answers `ok: false' with the reasons in `diagnostics' and
no `error' field.  Read as a refusal it printed \"the engine refused and said
nothing about why\" directly above the diagnostics that said why — an interface
contradicting itself in adjacent lines."
  (let ((failed '((ok . nil)
                  (diagnostics . (((severity . "error") (message . "A bracket isn't closed")))))))
    (should-not (ksav--refused failed))
    (should (equal '("error: A bracket isn't closed") (ksav--diagnostics failed))))
  ;; …and a refusal with genuinely nothing in it still says so, because silence
  ;; is the one thing that must never be shown as success.
  (should (ksav--refused '((ok . nil)))))

(ert-deftest ksav-diagnostics-are-read-out-with-their-severity ()
  (should (equal '("error: line 3")
                 (ksav--diagnostics '((diagnostics . (((severity . "error") (message . "line 3")))))))))

(ert-deftest ksav-a-diagnostic-says-where-it-is ()
  "The engine computes a line, a column, the command and a suggestion for every
diagnostic — the browser editor puts a mark in its gutter from exactly those —
and this printed the severity and the message and dropped the rest.  So a writer
with a three-hundred-line sefer read \"the command here is missing an argument\"
and went looking by eye.

The shape is the one `compilation-mode` and `next-error` already walk."
  (let ((buffer-file-name "/seforim/kuntres.ksav"))
    (should (equal '("kuntres.ksav:5:2: error: חסר ארגומנט [#סעיף]")
                   (ksav--diagnostics
                    '((diagnostics . (((severity . "error")
                                       (message . "חסר ארגומנט")
                                       (line . 5) (column . 2)
                                       (about . "#סעיף")))))))))
  ;; A misspelling carries the name it meant, which is the whole value of the
  ;; field and reached nobody outside the browser.
  (let ((buffer-file-name "/seforim/kuntres.ksav"))
    (should (equal '("kuntres.ksav:1: error: אין פקודה — did you mean #כותרת1?")
                   (ksav--diagnostics
                    '((diagnostics . (((severity . "error")
                                       (message . "אין פקודה")
                                       (line . 1)
                                       (did_you_mean . "כותרת1")))))))))
  ;; …and a diagnostic with nowhere to point invents nothing. A position that is
  ;; not a position sends the reader to a line with nothing wrong with it.
  (should (equal '("error: אין קובץ")
                 (ksav--diagnostics
                  '((diagnostics . (((severity . "error") (message . "אין קובץ"))))))))
  ;; A line out of an included document names that document rather than the
  ;; buffer, which is the reason the engine computes the field at all.
  (let ((buffer-file-name "/seforim/kuntres.ksav"))
    (should (equal '("perek-b.ksav:7:3: error: משהו")
                   (ksav--diagnostics
                    '((diagnostics . (((severity . "error") (message . "משהו")
                                       (line . 7) (column . 3)
                                       (file . "perek-b.ksav"))))))))))

(ert-deftest ksav-a-count-of-pages-agrees-with-itself ()
  "One page is singular in both halves of the sentence.  Written inline at two
sites, one of them produced \"1 page were typeset\"."
  (should (string= "1 page was" (ksav--pages-said 1)))
  (should (string= "3 pages were" (ksav--pages-said 3)))
  (should (string= "0 pages were" (ksav--pages-said 0))))

;;;; ------------------------------------------------------------- the page

(ert-deftest ksav-a-page-is-measured-in-its-own-coordinates ()
  "The `viewBox' is Typst points, which is what `jump' and `reveal' speak.

Without it a click would have to be converted through the window size, the
zoom, and whatever Emacs decided to scale the image to — three numbers, any one
of which can be wrong on its own."
  (let ((box (ksav--view-box "<svg xmlns=\"…\" viewBox=\"0 0 595.28 841.89\" width=\"100\">")))
    (should box)
    (should (< (abs (- (car box) 595.28)) 0.01))
    (should (< (abs (- (cdr box) 841.89)) 0.01)))
  ;; A page with no box is not a crash: it is a page that cannot be clicked on.
  (should-not (ksav--view-box "<svg width=\"100\"></svg>")))

(ert-deftest ksav-a-mark-goes-inside-the-page ()
  "Emacs can overlay an image and cannot overlay a place *within* one, so the
mark is drawn into the SVG in the coordinates the answer came back in."
  (let ((marked (ksav--svg-marked "<svg viewBox=\"0 0 10 10\"><g/></svg>" 100 200)))
    (should (string-match-p "<rect" marked))
    (should (string-suffix-p "</svg>" marked))
    ;; Inside the page, not appended after it.
    (should (< (string-match-p "<rect" marked) (string-match-p "</svg>" marked))))
  ;; Something that is not an SVG comes back untouched rather than corrupted.
  (should (string= "not a page" (ksav--svg-marked "not a page" 1 1))))

;;;; --------------------------------------------------------- offsets and columns

(ert-deftest ksav-doc-offsets-cross-between-buffer-and-utf16 ()
  "Hebrew points and astral characters are counted as the engine counts them.
Every offset on the wire is UTF-16, while Emacs counts characters in the
buffer: a combining point is one unit on both sides, and an astral character is
two units on one side and one on the other."
  (let ((text "אָ 𝔸ב"))
    ;; Buffer positions: 1 before א, 2 before ָ, 3 before space, 4 before 𝔸, 5 before ב, 6 after ב.
    (should (= 0 (ksav-doc--offset text 1)))
    (should (= 2 (ksav-doc--offset text 3)))
    (should (= 5 (ksav-doc--offset text 5)))
    (should (= 1 (ksav-doc--position text 0)))
    (should (= 3 (ksav-doc--position text 2)))
    ;; A UTF-16 offset inside the surrogate pair lands before the character, not
    ;; in the middle of it — the best boundary there is.
    (should (= 4 (ksav-doc--position text 3)))
    (should (= 4 (ksav-doc--position text 4)))
    (should (= 5 (ksav-doc--position text 5)))))

(ert-deftest ksav-preview-sends-a-character-column-not-a-display-column ()
  "`current-column' counts width; the engine counts characters.
A Hebrew point has no width and a tab has several, so the two disagree on the
kernel of a Hebrew document."
  (with-temp-buffer
    (insert "אָ\t𝔸x")
    (goto-char (point-min))
    (forward-char 2)                 ; after א and its point
    (should (= 3 (ksav-preview--character-column)))
    (forward-char 1)                 ; after the tab
    (should (= 4 (ksav-preview--character-column)))
    (forward-char 1)                 ; after the astral character
    (should (= 5 (ksav-preview--character-column)))))

(ert-deftest ksav-reveal-and-places-count-absolute-lines-under-narrowing ()
  "A narrowed buffer still speaks of lines in the whole document.
The engine counts lines in the body it is sent, and that body is the whole
buffer; `line-number-at-pos' counts from the start of the narrowed region
unless told otherwise."
  (let ((sent nil))
    (with-temp-buffer
      (ksav-mode)
      (insert "line 1\nline 2\nline 3\nline 4\n")
      (narrow-to-region (save-excursion (goto-char (point-min)) (forward-line 2) (point))
                        (point-max))
      (goto-char (point-min))
      (cl-letf (((symbol-function 'ksav-call)
                 (lambda (service payload)
                   (cond
                    ((equal service "reveal")
                     (setq sent payload)
                     '((ok . t) (points . (((page . 0) (x_pt . 1) (y_pt . 1))))))
                    ((equal service "compile") '((ok . t) (pages_svg . ())))
                    (t '((ok . t)))))))
        (ksav-reveal))
      (should (= 3 (alist-get 'line sent)))))
  (let ((sent nil))
    (with-temp-buffer
      (ksav-mode)
      (insert "line 1\nline 2\nline 3\nline 4\n")
      (narrow-to-region (save-excursion (goto-char (point-min)) (forward-line 2) (point))
                        (point-max))
      (goto-char (point-min))
      (cl-letf (((symbol-function 'ksav-call)
                 (lambda (service payload)
                   (when (equal service "places")
                     (setq sent payload)
                     '((ok . t) (places . (1)))))))
        (ksav-places))
      (should (= 3 (alist-get 'line sent))))))

(ert-deftest ksav-spell-and-refresh-read-the-whole-document-when-narrowed ()
  "Checking spelling or refreshing sources on a narrowed buffer checks it all.
`buffer-string' respects the visible region, as `ksav-narrow-to-notes' makes
it, so both sent only the notes."
  (let ((spelled nil)
        (refreshed nil))
    (with-temp-buffer
      (ksav-mode)
      (insert "א\nשגוי\nג\n")
      (narrow-to-region (save-excursion (goto-char (point-min)) (forward-line) (point))
                        (save-excursion (goto-char (point-max)) (forward-line -1) (point)))
      (cl-letf (((symbol-function 'ksav-call)
                 (lambda (_service payload)
                   (setq spelled (alist-get 'text payload))
                   '((ok . t) (misspellings . nil))))
                ((symbol-function 'ksav-ask)
                 (lambda (_service payload)
                   (setq refreshed (alist-get 'markup payload))
                   '((ok . t) (quotes . nil)))))
        (ksav-spell-buffer)
        (ksav-refresh-sources)))
    (should (equal spelled "א\nשגוי\nג\n"))
    (should (equal refreshed "א\nשגוי\nג\n"))))

(ert-deftest ksav-format-to-says-what-the-conversion-could-not-keep ()
  "The engine's export warnings are shown, not swallowed.
The format answer carries `warnings' (feature and detail), while the client
read a `dropped' field only an import answer has, so every lost construct in an
export was silent."
  (let ((said nil))
    (cl-letf (((symbol-function 'ksav-ask)
               (lambda (service _)
                 (should (equal service "format"))
                 '((ok . t) (text . "out")
                   (warnings . (((feature . "underline")
                                  (detail . "underlined text cannot be carried")))))))
              ((symbol-function 'message)
               (lambda (fmt &rest args) (push (apply #'format fmt args) said))))
      (with-temp-buffer (ksav-format-to "markdown")))
    (should (cl-some (lambda (m) (string-match-p "underline" m)) said))))

(ert-deftest ksav-validity-sends-a-json-false-as-false ()
  "The page setup's `:false' is `false' on the wire, not the keyword string.
`json-encode' writes `:false' as a keyword, which the engine declines as a
boolean and lays the document out with the shipped default instead."
  (let ((ksav--container '((config . ((two_sided . :false)))))
        (sent nil))
    (cl-letf (((symbol-function 'ksav-ask)
               (lambda (_ payload)
                 (setq sent (alist-get 'setup payload))
                 '((ok . t) (valid . t) (refusals . nil) (spec_refusals . nil)))))
      (with-temp-buffer (ksav-validity)))
    (should (eq json-false (alist-get 'two_sided sent)))))

;;;; -------------------------------------------------------------- the sefarim

(defmacro ksav-tests--with-catalogue (&rest body)
  "Run BODY with a small, known sefarim catalogue in place of the engine's."
  (declare (indent 0))
  `(let ((ksav--sefarim '(((canonical . "בבא מציעא") (kind . "shas") (order . 30)
                           (aliases . ("ב\"מ" "בבא מציעה")))
                          ((canonical . "שולחן ערוך") (kind . "posek") (order . 90)
                           (aliases . ("שו\"ע"))))))
     ,@body))

(ert-deftest ksav-an-alias-completes-to-the-name-the-index-files-it-under ()
  "The whole value of the catalogue.  A sefer written as it is abbreviated is a
sefer the source index files somewhere else."
  (ksav-tests--with-catalogue
    (let ((names (ksav--sefer-names)))
      (should (equal "בבא מציעא" (cdr (assoc "ב\"מ" names))))
      (should (equal "בבא מציעא" (cdr (assoc "בבא מציעא" names))))
      (should (equal "שולחן ערוך" (cdr (assoc "שו\"ע" names)))))))

(ert-deftest ksav-sefer-completion-is-offered-inside-a-string-and-not-outside ()
  (ksav-tests--with-catalogue
    (with-temp-buffer
      (ksav-mode)
      (insert "#ציון_מקור(\"בבא")
      (should (ksav-sefer-completion-at-point))
      ;; …and the same buffer with point outside the string offers nothing, so
      ;; this never fights with whatever else the writer has on TAB.
      (insert "\")")
      (should-not (ksav-sefer-completion-at-point)))))

;;;; ------------------------------------------------------------------- the mode

(ert-deftest ksav-mode-wires-up-the-catalogue-and-the-library ()
  "Two hooks, both of which are the only way their feature is ever reached."
  (with-temp-buffer
    (ksav-mode)
    (should (memq #'ksav-sefer-completion-at-point completion-at-point-functions))
    (should (memq #'ksav--tell-girsa-on-save after-save-hook))))

(ert-deftest ksav-mode-binds-a-key-for-every-part-of-the-product ()
  "Not a count: the commands that would otherwise be reachable only by somebody
who read the source."
  (dolist (command '(ksav-compile ksav-export-pdf ksav-export-typst
                     ksav-new-from-template ksav-insert-command ksav-insert-sefer
                     ksav-spell-buffer ksav-correct-word ksav-reveal
                     ksav-inbox ksav-yank-source ksav-mekoros ksav-search-in-girsa
                     ksav-linkify ksav-refresh-sources ksav-quote
                     ksav-git-status ksav-git-commit ksav-git-log ksav-git))
    (should (where-is-internal command ksav-mode-map))))

(ert-deftest ksav-telling-girsa-needs-no-engine-of-its-own ()
  "A courtesy errand must not boot a typesetter.

`ksav-tell-girsa-saved' runs from `after-save-hook', and going through
`ksav-call' would start an engine on the first save of any `.ksav' file — a
hundred megabytes of Typst, to deliver a message that nothing is listening for."
  (let ((called nil))
    (cl-letf (((symbol-function 'ksav-running-p) (lambda () nil))
              ((symbol-function 'ksav-call) (lambda (&rest _) (setq called t) nil)))
      (with-temp-buffer
        (setq buffer-file-name "/tmp/a-sefer.ksav")
        (ksav-tell-girsa-saved)
        (set-buffer-modified-p nil))
      (should-not called))))

(ert-deftest ksav-nothing-listening-is-not-an-engine-running ()
  "`ksav-running-p' says no when nothing is listening.

Needs no engine and is therefore the one assertion in this file that runs
everywhere, which is the point of it: the live tests below cannot detect this
themselves.  When this returns t wrongly, `ksav-start' takes its
already-answering branch, starts nothing, and hands back an address — so every
live test fails at its first call and none of them says why.

Not a hypothetical.  Reading the buffer `url-retrieve-synchronously' returns,
rather than an HTTP status, is t on GNU/Linux under Emacs 30.2 and nil on
Windows under the same version.  CI runs 27.1, the declared minimum, and was
green throughout."
  (let ((ksav-server-url nil)
        ;; A port in the ephemeral range and not `ksav-port', so a real engine
        ;; started by a live test below cannot make this pass.
        (ksav-port 47893))
    (should-not (ksav-running-p))))

;;;; ---------------------------------------------------------------- with an engine

;; #252: the live tests must run against the engine this tree built, not
;; whatever older `ksav' happens to come first on `exec-path' (a desk with a
;; stale ~/.local/bin desktop install used to start that one, in a window,
;; and report its results as this tree's). The tree's release binary wins when
;; it is there; the live test below says which program and version ran.
(defconst ksav-tests--tree-engine
  (let* ((here (file-name-directory
                (expand-file-name (or load-file-name buffer-file-name "ksav-tests.el"))))
         (binary (expand-file-name "../../engine/target/release/ksav" here)))
    (and (file-executable-p binary) binary))
  "This tree's built `ksav' binary, or nil when it has not been built.")

(when ksav-tests--tree-engine
  (add-to-list 'exec-path (file-name-directory ksav-tests--tree-engine)))

(defun ksav-tests--engine-wanted-p ()
  "Should the live tests run, and is that a choice or a requirement?

Three states, and the third one was paid for.

Returns t when there is an engine to talk to.  Signals when there is not *and*
`KSAV_EMACS_LIVE' is set — which is what the gate's live check does, so the half
of this file that proves this package talks to a real engine cannot quietly stop
running on the one machine whose job is to run it.

And returns nil when `KSAV_EMACS_TEST_OFFLINE' is set, **whether or not** there
is an engine on `exec-path'.  The gate runs this suite twice: once as the
package's own decisions, which must hold with nothing installed, and once as the
wire to a real engine.  The first of those was decided by looking for a `ksav'
binary, and the machine this was written on has one in `~/.local/bin' — so the
run that is supposed to need nothing quietly became a live run against whatever
binary happened to be there.  It hung for eight minutes and failed, in the one
check whose whole claim is that it is quick and needs nothing.  Naming the
offline half is the fix: a half asked for by name is the half that runs."
  (cond
   ((and (getenv "KSAV_EMACS_TEST_OFFLINE") (getenv "KSAV_EMACS_LIVE"))
    (error "KSAV_EMACS_TEST_OFFLINE and KSAV_EMACS_LIVE ask for opposite halves"))
   ((getenv "KSAV_EMACS_TEST_OFFLINE") nil)
   (t
    (let ((have (and (executable-find ksav-executable) t)))
      (when (and (not have) (getenv "KSAV_EMACS_LIVE"))
        (error "KSAV_EMACS_LIVE is set and there is no `%s' on exec-path" ksav-executable))
      have))))

(defun ksav-tests--engine-skip-reason ()
  "Why the live tests are not running, in words that say where they do run."
  (if (getenv "KSAV_EMACS_TEST_OFFLINE")
      (concat "the offline half was asked for (KSAV_EMACS_TEST_OFFLINE); the live"
              " half runs as `node tools/gate.mjs emacs-tests-live'")
    (format "no %s binary on exec-path" ksav-executable)))

(defmacro ksav-tests--with-engine (&rest body)
  "Run BODY against a real engine, or skip when there is none."
  (declare (indent 0))
  `(if (not (ksav-tests--engine-wanted-p))
       (ert-skip (ksav-tests--engine-skip-reason))
     (unwind-protect (progn ,@body) (ksav-stop))))

(ert-deftest ksav-live-runs-the-engine-this-tree-built ()
  "Name the engine and version the live tests run, and prefer this tree's own.
The old failure was silent: a month-old installed binary answered every live
test and nothing in the output said which one it was (#252)."
  (ksav-tests--with-engine
    (let* ((program (ksav-engine-program))
           (version (with-temp-buffer
                      (call-process program nil t nil "--version")
                      (replace-regexp-in-string "[\n\r]+\\'" "" (buffer-string)))))
      (message "Ksav Emacs live tests run %s (%s)" program version)
      (should (string-prefix-p "ksav " version))
      (when ksav-tests--tree-engine
        (should (equal (file-truename program)
                       (file-truename ksav-tests--tree-engine)))))))

(ert-deftest ksav-live-compiles-a-document ()
  (ksav-tests--with-engine
    (with-temp-buffer
      (insert "#כותרת1[פרק ראשון]\n\nשלום עולם.\n")
      (let ((answer (ksav-call "compile" `((body . ,(buffer-string))))))
        (should-not (ksav--refused answer))
        (should (= 1 (length (alist-get 'pages_svg answer))))
        ;; A real page, from a real Typst layout — not an empty string that
        ;; would draw as nothing and look like a preview that failed.
        (should (string-match-p "<svg" (car (alist-get 'pages_svg answer))))))))

(ert-deftest ksav-live-lays-a-wrapped-document-out-the-way-it-was-saved ()
  "A document's own page setup and commands reach the engine, end to end.

The whole chain in one test, because each link was broken on its own: the file
is the wrapped form, so `ksav--unwrap' has to find the body; the body uses a
command only this document defines, so `ksav-request' has to put the preamble
in front of it or nothing compiles; and the page setup is A5 landscape, so the
page that comes back has to be a different shape from the shipped default or
the config went nowhere.

Six call sites used to send `((body . ,(buffer-string)))' and nothing else, and
every one of these failures was silent — a page that compiled and was wrong."
  (ksav-tests--with-engine
    (let ((file (make-temp-file "ksav-wrapped-" nil ".ksav"))
          (shipped nil))
      (unwind-protect
          (progn
            (let ((coding-system-for-write 'utf-8-unix))
              (write-region
               (json-serialize
                '((format . "ksav-document") (version . 1) (title . "kuntres")
                  (body . "#דגש[שלום]\n")
                  (customCommands . "#let דגש(x) = strong(x)")
                  (config . ((paper . "a5") (margin_cm . 1.0)))))
               nil file nil 'silent))
            ;; The shipped shape, to compare against.
            (with-temp-buffer
              (setq shipped (alist-get 'pages_svg
                                       (ksav-call "compile" '((body . "שלום\n"))))))
            (with-current-buffer (find-file-noselect file)
              (unwind-protect
                  (let ((answer (ksav-call "compile" (ksav-request))))
                    ;; The wrapper never reached the engine.
                    (should (equal (buffer-string) "#דגש[שלום]\n"))
                    ;; It compiled, which it cannot do without the preamble:
                    ;; `#דגש' exists in this document and nowhere else.
                    (should-not (ksav--refused answer))
                    (should-not (ksav--diagnostics answer))
                    (should (= 1 (length (alist-get 'pages_svg answer))))
                    ;; And on its own paper. A5 is not A4, so the page the
                    ;; engine drew must not be the shipped one.
                    (should-not (equal (car (alist-get 'pages_svg answer))
                                       (car shipped))))
                (set-buffer-modified-p nil)
                (kill-buffer))))
        (ignore-errors (delete-file file))))))

(ert-deftest ksav-live-reports-a-broken-document-rather-than-a-blank-page ()
  (ksav-tests--with-engine
    (let ((answer (ksav-call "compile" '((body . "#כותרת1[לא נסגר")))))
      (should (or (ksav--refused answer) (ksav--diagnostics answer)))
      ;; And the diagnostic says something. A refusal with no words in it is the
      ;; failure this whole product is being audited for.
      (should (cl-some (lambda (l) (> (length l) 8)) (ksav--diagnostics answer))))))

(ert-deftest ksav-live-keeps-the-last-good-page-while-a-document-is-broken ()
  "A writer types through broken states continuously.

Blanking the preview at every keystroke that has not finished yet makes it
useless exactly when it is being used — which is what the first draft did: it
drew whatever `pages_svg' held whenever there was no outright refusal, so an
unclosed bracket emptied the page and reported \"0 pages were typeset\" beside a
diagnostic explaining the bracket."
  (ksav-tests--with-engine
    (when (get-buffer ksav-preview-buffer) (kill-buffer ksav-preview-buffer))
    (with-temp-buffer
      (ksav-mode)
      (insert "#כותרת1[פרק ראשון]\n\nשלום.\n")
      (ksav-compile))
    (should (get-buffer ksav-preview-buffer))
    (let ((good (with-current-buffer ksav-preview-buffer (buffer-string))))
      (with-temp-buffer
        (ksav-mode)
        (insert "#כותרת1[לא נסגר")
        (ksav-compile))
      ;; The diagnostics are shown…
      (should (get-buffer ksav-trouble-buffer))
      (should (with-current-buffer ksav-trouble-buffer
                (save-excursion (goto-char (point-min)) (search-forward "did not compile" nil t))))
      ;; …and the page is untouched.
      (should (string= good (with-current-buffer ksav-preview-buffer (buffer-string)))))))

(ert-deftest ksav-live-takes-the-diagnostics-away-once-it-compiles ()
  "A stale error buffer beside a good page is a report on a document that no
longer exists."
  (ksav-tests--with-engine
    (with-temp-buffer
      (ksav-mode)
      (insert "#כותרת1[לא נסגר")
      (ksav-compile))
    (should (get-buffer ksav-trouble-buffer))
    (with-temp-buffer
      (ksav-mode)
      (insert "שלום.\n")
      (ksav-compile))
    (should-not (get-buffer ksav-trouble-buffer))))

(ert-deftest ksav-live-offers-the-engines-own-vocabulary ()
  (ksav-tests--with-engine
    (let ((commands (ksav-commands)))
      (should (> (length commands) 20))
      (dolist (c commands)
        (should (stringp (alist-get 'he c)))
        (should (stringp (alist-get 'en c))))
      ;; Deprecated commands still compile and are no longer offered — the
      ;; engine's own rule, and this client has to keep it or it becomes the one
      ;; surface still pointing at them.
      (should-not (cl-some (lambda (c) (eq t (alist-get 'deprecated c))) commands)))))

(ert-deftest ksav-live-notes-lists-each-notes-own-prose ()
  "A note's body is this buffer's text between the offsets the answer carries.

`ksav-notes' read a `text' field the answer no longer sends (#325), and listed
notes with no words; the body is sliced from our own text, in UTF-16 offsets."
  (ksav-tests--with-engine
    (let ((source (generate-new-buffer " ksav-notes-source")))
      (unwind-protect
          (with-current-buffer source
            (insert "𝔸\n#הערה[גוף ההערה]")
            (ksav-notes)
            (with-current-buffer "*ksav notes*"
              (should (string-match-p "גוף ההערה" (buffer-string)))))
        (when (get-buffer "*ksav notes*") (kill-buffer "*ksav notes*"))
        (when (buffer-live-p source) (kill-buffer source))))))

(ert-deftest ksav-live-spells-hebrew ()
  (ksav-tests--with-engine
    (let ((answer (ksav-call "spell" '((text . "שלום עולם קשקשתיבלגז") (user_words . "")))))
      (should-not (ksav--refused answer))
      (should (alist-get 'misspellings answer)))))

(ert-deftest ksav-live-writes-a-pdf ()
  (ksav-tests--with-engine
    (let ((file (make-temp-file "ksav-emacs-" nil ".pdf")))
      (unwind-protect
          (with-temp-buffer
            (insert "שלום.\n")
            (ksav-export-pdf file)
            (should (file-exists-p file))
            ;; The bytes, not the size: a PDF written through a text coding
            ;; system is the right length and opens nowhere.
            (with-temp-buffer
              (set-buffer-multibyte nil)
              (let ((coding-system-for-read 'no-conversion))
                (insert-file-contents-literally file))
              (should (string-prefix-p "%PDF" (buffer-string)))))
        (ignore-errors (delete-file file))))))

(ert-deftest ksav-live-assembles-without-laying-anything-out ()
  "`assemble' is the `format!' a compile does before the layout starts.

Asked for through `compile' it would cost a full typesetting run and a base64
PDF to obtain a string that was ready before either began."
  (ksav-tests--with-engine
    (let* ((answer (ksav-call "assemble" '((body . "#כותרת1[פרק ראשון]\n\nשלום.\n"))))
           (source (alist-get 'typst_source answer)))
      (should (stringp source))
      ;; The prelude and the writer's words, in one string.
      (should (> (length source) 100))
      (should (string-match-p "פרק ראשון" source))
      ;; And no pages: nothing was laid out.
      (should-not (alist-get 'pages_svg answer)))))

(ert-deftest ksav-live-writes-the-typst-source-as-utf-8 ()
  "The bytes, not the length.

Emacs picks a coding system for a new file from the locale, and a buffer of
Hebrew is not representable in a Latin-1 one — so an Emacs on such a machine
stops in the middle of an export to ask which coding system to use, and a batch
one fails reading from stdin.  The same trap as writing a PDF, one file over."
  (ksav-tests--with-engine
    (let ((file (make-temp-file "ksav-emacs-" nil ".typ")))
      (unwind-protect
          (with-temp-buffer
            (insert "#כותרת1[פרק ראשון]\n\nשלום.\n")
            (ksav-export-typst file)
            (should (file-exists-p file))
            (with-temp-buffer
              (set-buffer-multibyte nil)
              (let ((coding-system-for-read 'no-conversion))
                (insert-file-contents-literally file))
              ;; ש is D7 A9 in UTF-8, and one unrepresentable byte in Latin-1.
              (should (string-match-p "\xd7\xa9" (buffer-string)))))
        (ignore-errors (delete-file file))))))

(ert-deftest ksav-live-goes-from-the-text-to-the-page-and-back ()
  "The two directions agree about where a line of the document is.

Checked as *near*, not as *equal*, and the difference is a fact about the two
questions rather than a slack tolerance.  `reveal' answers where a place in the
source is, and a cursor position is a zero-width place between glyphs — at
column 1 of a right-to-left line it is the outer edge of the run.  `jump'
answers what is *under* a point, which needs a glyph to be there.  Handing the
first answer straight to the second lands just outside the text and is told,
correctly, that there is nothing there.

So what is asserted is what the pair is for: a click within a glyph's width of
where `reveal' pointed comes back with the line `reveal' was asked about.  A
desynchronisation worth catching — the wrong page, the wrong line, a stale
layout — moves that answer far further than a glyph.

Worth writing down while it is fresh: `reveal' gives the same point for every
column of a line, so it is line-granular in this document shape whatever the
column says.  That is `typst-ide''s own resolution and not something this
package can improve on from here."
  (ksav-tests--with-engine
    (let* ((body "#כותרת1[פרק ראשון]\n\nשורה ראשונה.\n\nשורה שניה.\n")
           (points (alist-get 'points (ksav-call "reveal" `((body . ,body)
                                                            (line . 3)
                                                            (column . 1))))))
      (should points)
      (let* ((at (car points))
             (page (alist-get 'page at))
             (x (alist-get 'x_pt at))
             (y (alist-get 'y_pt at))
             (found '()))
        (should (equal 0 page))
        (dolist (dx '(-14 -8 -4 4 8 14))
          (dolist (dy '(-4 0 4))
            (let ((back (ksav-call "jump" `((body . ,body) (page . ,page)
                                            (x_pt . ,(+ x dx)) (y_pt . ,(+ y dy))))))
              (when (alist-get 'line back)
                (push (alist-get 'line back) found)))))
        (should found)
        ;; Every hit near that point is the line that was asked about — not
        ;; merely "some line", which a wrong-by-one-line answer would satisfy.
        (should (equal '(3) (delete-dups (sort found #'<))))))))

(ert-deftest ksav-live-offers-the-engines-templates ()
  (ksav-tests--with-engine
    (let ((templates (ksav-templates)))
      (should (> (length templates) 3))
      (dolist (tpl templates)
        (should (stringp (alist-get 'he tpl)))
        (should (stringp (alist-get 'en tpl)))
        (should (member (alist-get 'lang tpl) '("he" "en")))
        ;; A template with no body is a menu entry that opens an empty buffer.
        (should (> (length (alist-get 'body tpl)) 0))))))

(ert-deftest ksav-live-knows-the-sefarim-and-their-aliases ()
  (ksav-tests--with-engine
    (let ((ksav--sefarim nil))
      (let ((catalogue (ksav-sefarim)))
        (should (> (length catalogue) 20))
        (let ((names (ksav--sefer-names)))
          ;; Every alias resolves to a canonical name that is itself in the
          ;; table — an alias pointing at a sefer nobody has is a completion
          ;; that inserts a name the source index cannot file.
          (dolist (row names)
            (should (assoc (cdr row) names))))))))

(ert-deftest ksav-live-suggests-a-correction ()
  (ksav-tests--with-engine
    ;; A word one letter away from a real one, so there is something to say.
    (let ((suggestions (ksav-suggestions "שלוס")))
      (should (listp suggestions)))))

(ert-deftest ksav-live-git-answers-about-a-document ()
  "A repository made for the occasion, so this says something on any machine.

The engine runs the git that is already there — there is no library linked in —
so a test that only ran inside Ksav's own checkout would be a test of Ksav's own
checkout."
  (ksav-tests--with-engine
    (let* ((dir (make-temp-file "ksav-git-" t))
           (file (expand-file-name "sefer.ksav" dir)))
      (unwind-protect
          (with-temp-buffer
            (setq buffer-file-name file)
            (insert "שלום.\n")
            ;; `utf-8-unix', or an Emacs whose locale is not UTF-8 stops to ask
            ;; which coding system can hold these letters — a question with
            ;; nobody to answer it in batch.  The same trap `ksav-export-typst'
            ;; has to avoid, found here first.
            (let ((coding-system-for-write 'utf-8-unix))
              (write-region (point-min) (point-max) file nil 'silent))
            ;; Not in a repository yet, and the answer says which of the three
            ;; things is missing rather than failing.
            (let ((before (ksav-git--call "status")))
              (should (alist-get 'git before))
              (should-not (alist-get 'root before)))
            (ksav-git--call "init")
            (let ((after (ksav-git--call "status")))
              (should (alist-get 'root after))
              (should (alist-get 'this after))
              ;; A file that has never been committed says so, which is a
              ;; different answer from "unchanged".
              (should-not (eq t (alist-get 'tracked (alist-get 'this after)))))
            ;; The buffer is visiting a file and `with-temp-buffer' kills it on
            ;; the way out, which asks "modified; kill anyway?" — a question
            ;; with nobody to answer it in batch, and a test that fails with
            ;; `end-of-file' about stdin.
            (set-buffer-modified-p nil))
        (ignore-errors (delete-directory dir t))))))

(ert-deftest ksav-live-every-errand-answers-or-says-why ()
  "The seven services that need the library beside Ksav, with no library there.

This is the state almost every reader is in — Girsa closed, or not installed —
and what it must never produce is silence.  Each of these either answers or
signals a `user-error' with words in it: *broken and unannounced* is the one
outcome that is worse than either."
  (ksav-tests--with-engine
    (dolist (errand '(("inbox" . nil)
                      ("clipboard-source" . nil)
                      ("mekoros" . ((phrase . "בראשית ברא")))
                      ("linkify" . ((text . "עיין בבא מציעא נט.")))
                      ("refresh" . ((markup . "שלום.\n")))
                      ("quote" . ((query . "berachos 2a")))
                      ("saved-here" . ((path . "/tmp/a-sefer.ksav")))))
      (let* ((name (car errand))
             (said nil))
        (should (ksav-service-native-p name))
        (condition-case err
            (ksav-ask name (cdr errand))
          (user-error (setq said (cadr err))))
        (when said
          ;; A refusal with nothing in it is the failure this whole product is
          ;; being audited for.
          (should (> (length said) 10)))))))

;;;; --------------------------------------------------------- getting an engine

(ert-deftest ksav-release-knows-this-machine ()
  "Every machine the tests run on is one Ksav publishes an engine for.

Not a tautology: the table lists four, and CI runs on the one this most needs
to be right about.  A row that stopped matching would send `ksav-start' down
the \"Ksav publishes none for your platform\" path on a platform it publishes
for, which is a refusal a reader would believe."
  (let ((row (ksav-release-this-machine)))
    (should row)
    (should (stringp (ksav-release-asset row)))
    (should (member (ksav-release-binary row) '("ksav" "ksav.exe")))))

(ert-deftest ksav-release-every-row-is-well-formed ()
  (should (>= (length ksav-release-targets) 4))
  (dolist (row ksav-release-targets)
    (should (stringp (nth 0 row)))
    (should (symbolp (nth 1 row)))
    (should (consp (nth 2 row)))
    (should (string-prefix-p "ksav-engine-" (ksav-release-asset row)))))

(ert-deftest ksav-release-url-is-the-newest-unless-a-tag-is-named ()
  "No tag means the newest release; a tag means that one.

Both spellings are GitHub's and they are not interchangeable — `latest/download'
has no tag in it and `download/TAG' has no `latest'.  Getting this wrong is a
404 at the one moment a new user is deciding whether this works."
  (let ((row (car ksav-release-targets)))
    (should (string-match-p "/releases/latest/download/" (ksav-release-url row nil)))
    (should (string-match-p "/releases/download/v9\\.9\\.9/" (ksav-release-url row "v9.9.9")))
    (should (string-suffix-p (ksav-release-asset row) (ksav-release-url row nil)))))

(ert-deftest ksav-with-no-engine-anywhere-the-message-names-the-command ()
  "The one message a reader with nothing installed will ever see.

It used to say \"set `ksav-executable' to the Ksav binary\", which is advice
about a variable given to the one person certain not to have a file to put in
it — there was no `ksav' binary published anywhere, for anybody, on any
platform.  True, and useless."
  (let ((ksav-executable "ksav-no-such-program-anywhere")
        (ksav-install-directory "/nonexistent/ksav")
        (ksav-server-url nil))
    (should-not (ksav-engine-program))
    (let ((message (cadr (should-error (ksav-start) :type 'user-error))))
      (should (string-match-p "ksav-install-engine" message)))))

(ert-deftest ksav-an-engine-on-exec-path-wins-over-a-downloaded-one ()
  "Order matters: a Ksav somebody installed deliberately is never shadowed."
  (let ((ksav-executable "emacs")) ; something that certainly exists
    (should (equal (ksav-engine-program) (executable-find "emacs")))))

(ert-deftest ksav-live-a-refused-download-is-not-written-to-disk ()
  "A 404 must not become a file.

`url-copy-file' — the obvious spelling — writes whatever comes back, so a
release with no such asset would produce a file containing an error page,
`ksav-install-engine' would mark it executable, and the failure would surface
much later as an engine that starts and dies.  Asked of the local engine rather
than of the network: it answers 404 for a path it does not route, which is the
same question without leaving the machine."
  (ksav-tests--with-engine
    (let ((file (make-temp-name (expand-file-name "ksav-refused" temporary-file-directory))))
      (unwind-protect
          (progn
            (should-error (ksav--download (concat (ksav-start) "/no-such-asset") file)
                          :type 'user-error)
            (should-not (file-exists-p file)))
        (ignore-errors (delete-file file))))))

(ert-deftest ksav-a-download-is-checked-against-the-releases-checksum ()
  "The release's SHA256SUMS is checked before the binary is renamed in (#298)."
  (let* ((file (make-temp-file "ksav-checksum"))
         (digest (ksav--sha256-file file))
         (sums (format "%s  ksav-engine-linux-x86_64\n%s  other-asset\n"
                       digest digest)))
    (unwind-protect
        (progn
          (should (equal (ksav--checksum-line sums "ksav-engine-linux-x86_64") digest))
          (should (equal (ksav--checksum-line sums "missing-asset") nil))
          (should (equal (ksav--verify-download file "ksav-engine-linux-x86_64" sums)
                         digest))
          (let ((message (cadr (should-error
                                (ksav--verify-download file "other-asset"
                                                       (replace-regexp-in-string
                                                        (regexp-quote digest)
                                                        (make-string 64 ?0) sums))
                                :type 'user-error))))
            (should (string-match-p "checksum" message)))
          (let ((message (cadr (should-error
                                (ksav--verify-download file "missing-asset" sums)
                                :type 'user-error))))
            (should (string-match-p "no checksum" message))))
      (ignore-errors (delete-file file)))))

(provide 'ksav-tests)
;;; ksav-tests.el ends here

(defun ksav--say (fn)
  "What FN's `message' calls said, as one string.

`cl-letf' over `message\'' rather than the `message-function' hook, because that
hook is read by the interactive \"message\" *command* and not by the function:
binding it captures nothing and the test passes for the wrong reason. And there
is no `with-message-to-string' — the name sounds right and does not exist."
  (require 'cl-lib)
  (let (said)
    (cl-letf (((symbol-function (quote message))
               (lambda (&rest args) (push (apply #'format args) said))))
      (funcall fn))
    (mapconcat #'identity (nreverse said) "\n")))

(ert-deftest ksav-opening-a-file-says-it-runs-the-commands-it-carries ()
  "A `.ksav' may carry a `#let' preamble, and opening it compiles one.

This package was silent about that while rendering a preview of whatever the
preamble produced, and a `.ksav' is a file people are sent. The engine says the
same thing for the CLI in `DocFile::advisories'; these are the editor's half,
and the names and line count arrive from the `docfile' service rather than a
second elisp reader."
  (let* ((container (ksav-tests--read-container
                     (json-serialize
                      '((format . "ksav-document")
                        (body . "x")
                        (customCommands . "#let דגש(x) = strong(x)\nlet bare = 1")))))
         (msg (ksav--say (lambda () (ksav--announce-preamble container)))))
    (should (string-match-p "דגש, bare" msg))
    (should (string-match-p "2 lines" msg))))

(ert-deftest ksav-the-announcement-names-the-commands-and-their-size ()
  "The sentence has to be the small true one.

Saying \"arbitrary code\" would send a reader hunting for an attack the sandbox
forecloses — packages are bundled and never fetched, the resolver's root is the
package directory, and the compile sits behind a timeout — and would make the
real and much smaller fact easy to wave away. So the wording is pinned."
  (let* ((container '((format . "ksav-document")
                       (customCommands . "#let דגש(x) = strong(x)\n#let mine(y) = y")
                       (preambleNames . ("דגש" "mine"))
                       (preambleLines . 2)))
         (msg (ksav--say (lambda () (ksav--announce-preamble container)))))
    (should (string-match-p "compiled with it" msg))
    (should (string-match-p "דגש, mine" msg))
    (should (string-match-p "2 lines" msg))
    (dolist (overclaim '("arbitrary" "malicious" "untrusted" "attack" "exploit"))
      (should-not (string-match-p overclaim msg)))))

(ert-deftest ksav-a-save-writes-beside-and-renames-over ()
  "A save must not truncate the file it replaces if the write fails half-way.

`write-region' truncates the target and then writes, so a full disk or a crash
mid-write leaves a truncated sefer.  The wrapped-file save writes a neighbour
and renames over it — the shape the desktop shell already uses for Ksav's own
saves — and it keeps the document's own permissions and leaves no neighbour
behind."
  (let* ((dir (make-temp-file "ksav-save-" t))
         (file (expand-file-name "sefer.ksav" dir)))
    (unwind-protect
        (progn
          ;; Fixed coding, or an Emacs whose locale is not UTF-8 stops in batch
          ;; to ask which coding system can hold these letters.
          (let ((coding-system-for-write 'utf-8-unix))
            (with-temp-file file (insert "ישן\n")))
          (set-file-modes file #o640)
          (let ((buffer-file-name file))
            (ksav--write-file-atomically "חדש\n"))
          (should (equal (with-temp-buffer
                           (insert-file-contents file)
                           (buffer-string))
                         "חדש\n"))
          ;; Windows does not keep Unix permission bits; this half can only be
          ;; measured where the filesystem has them.
          (unless (eq system-type 'windows-nt)
            (should (equal (file-modes file) #o640)))
          (should (equal (directory-files dir nil "^\\.ksav-saving-") nil)))
      (delete-directory dir t))))

(ert-deftest ksav-a-plain-document-is-not-announced ()
  "Most `.ksav' files are plain text with no preamble at all.

An announcement on every open is an announcement nobody reads, so the negative
half is asserted as firmly as the positive one."
  (let ((silent (lambda (container)
                  (ksav--say (lambda () (ksav--announce-preamble container))))))
    (should (equal (funcall silent '((format . "ksav-document")
                                     (body . "shalom")))
                   ""))
    (should (equal (funcall silent '((format . "ksav-document")
                                     (customCommands . "  \n ")))
                   ""))
    (should (equal (funcall silent nil) ""))))

;;;; ------------------------------------------- the wire, asked of every service

;; #234 reached an installed package and nothing here could see it.
;;
;; `ksav-commands' and `ksav-templates' read the *envelope* as if it were the
;; list — `022391f` had moved both services to `{ok, commands: [...]}` and this
;; package's readers were not moved with them — so `M-x ksav-insert-command'
;; offered `ok · commands' and nothing raised. The two live tests below caught it
;; one service at a time, after the fact; what this package never had is the
;; claim the *client* needs, which is the same claim `app/test/wire.test.mjs`
;; makes for the desktop application: **every service answers one shape, and this
;; package may only read names out of it.**
;;
;; Derived from the sources rather than listed here: a list of eleven service
;; names is a list that goes stale the first time somebody adds a twelfth call.
;; So the sweep reads every `(ksav-call "…")` in the package's own `.el` files.

(defconst ksav-tests--here
  ;; Read at load time, when `load-file-name' is bound. Asking inside the
  ;; function below answers nil in `--batch', where there is no buffer visiting
  ;; the file, and a sweep over no directory reports every claim as vacuous.
  (file-name-directory (or load-file-name buffer-file-name))
  "Where this test file was loaded from.")

(defun ksav-tests--services-called-from-source ()
  "Every service this package calls, read out of its own sources."
  (let ((dir (or ksav-tests--here default-directory))
        (names nil))
    (dolist (file (directory-files dir t "\\.el\\'"))
      ;; Not this file: its own fixture strings would otherwise count as calls.
      (unless (string-match-p "ksav-tests\\.el\\'" file)
        (with-temp-buffer
          (insert-file-contents file)
          (goto-char (point-min))
          (while (re-search-forward "(ksav-\\(?:call\\|ask\\) \"\\([a-z-]+\\)\"" nil t)
            (cl-pushnew (match-string 1) names :test #'equal)))))
    names))

(ert-deftest ksav-the-sweep-finds-the-calls-there-are ()
  ;; A sweep that matches nothing is the failure mode this whole file is about;
  ;; eleven is what the package calls today, and a floor rather than a count so
  ;; adding a call does not fail the test.
  (let ((names (ksav-tests--services-called-from-source)))
    (should (>= (length names) 11))
    (should (member "commands" names))
    (should (member "compile" names))
    (should (member "sefarim" names))))

(ert-deftest ksav-live-every-service-this-package-calls-answers-the-envelope ()
  "One answer shape, for every service this package talks to.

The body sent here is deliberately `{}` or nothing, so most of these answers are
*refusals* — which is the point: `#215` made a refusal and a success the same
shape (`ok` present, and either the payload or an `error`), and a service that
went back to answering a bare array or a bare number would read here as an answer
with no `ok` at all. That is exactly what happened to `commands` and `templates`
in `#234`: nothing raised, because an alist of two conses is a good alist."
  (ksav-tests--with-engine
    (let ((names (ksav-tests--services-called-from-source)))
      (should (>= (length names) 11))
      (dolist (name names)
        (let* ((answer (ksav-call name nil))
               (ok (assoc 'ok answer))
               (err (alist-get 'error answer)))
          ;; An object, not a list of rows: `json-parse-string' answers a JSON
          ;; array as a list of rows and an object as an alist, and the two are
          ;; told apart by whether the entries are conses.
          (should (consp answer))
          ;; An object parses to an alist of conses; a JSON array parses to a
          ;; list of rows, so this line is the shape claim and not a formality.
          (should (consp (car answer)))
          (should ok)
          ;; `ok' is a **boolean** — `t' or, parsed, `nil' — and never a second
          ;; payload wearing the same name. A service that answered a string or a
          ;; list here would be answering a shape this client cannot read.
          (should (memq (cdr ok) '(t nil :false)))
          ;; A refusal says why. `#215`'s whole argument is that a refusal with no
          ;; sentence is a failure a writer cannot act on.
          (when (null (cdr ok))
            (should (stringp err))
            (should (> (length err) 0))))))))

(ert-deftest ksav-live-the-lists-this-package-reads-travel-under-their-own-names ()
  "The three registry lists, read by name — `#234`'s defect, kept shut.

Their readers are covered by the live tests for each of them; what is asserted
here is the *wire*, so that a future service joining the same family is asked the
same question: which key holds the rows?"
  (ksav-tests--with-engine
    (dolist (pair '(("commands" . commands) ("templates" . templates) ("sefarim" . sefarim)))
      (let* ((name (car pair))
             (key (cdr pair))
             (answer (ksav-call name nil))
             (rows (alist-get key answer)))
        (should (listp rows))
        (should (> (length rows) 0))
        ;; The rows are objects with a name of their own, not strings — the
        ;; readers all take `alist-get' of `he'/`en'/`canonical'.
        (should (consp (car rows)))))))
