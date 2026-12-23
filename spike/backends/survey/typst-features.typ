#set page(width: 12cm, height: auto, margin: 1.5cm)
#set text(lang: "he", dir: rtl)
#set par.line(numbering: n => str(n))
#let hb(n) = {
  let ones = ("א","ב","ג","ד","ה","ו","ז","ח","ט")
  if n <= 9 { ones.at(n - 1) } else { str(n) }
}
שלום#footnote(numbering: n => hb(n))[חיצוני#footnote(numbering: n => hb(n))[פנימי#footnote[עמוק]]] עולם.

#grid(columns: (1fr, 1fr), column-gutter: 1em, [מקור א], [תרגום א])

#place(top + right, dx: -0.5cm, dy: 0.2cm)[הערת שוליים בצד]
טקסט עם הערה בצד#footnote[הערה רגילה].
