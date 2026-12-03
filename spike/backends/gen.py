#!/usr/bin/env python3
"""Phase 0 spike generator: the same Hebrew text as LuaLaTeX+reledmac and as
ConTeXt LMTX, scaled by the number of simanim. Usage: gen.py latex|context N"""
import sys, pathlib

FONTS = (pathlib.Path(__file__).resolve().parents[2] / "ksav/engine/assets/fonts").as_posix() + "/"

MAIN = ["אָסוּר לוֹ לָאָדָם שֶׁיֵּהָנֶה מִן הָעוֹלָם הַזֶּה בְּלֹא בְּרָכָה", "וְכָל הַנֶּהֱנֶה בְּלֹא בְּרָכָה כְּאִלּוּ מָעַל",
        "וּמִכָּאן לָמְדוּ שֶׁצָּרִיךְ לְבָרֵךְ סָמוּךְ לַהֲנָאָתוֹ מַמָּשׁ", "וְלֹא יַפְסִיק בֵּינְתַיִם",
        "הָיוּ לְפָנָיו מִינִים הַרְבֵּה מַקְדִּים אֶת הֶחָבִיב", "וְאִם אֵין בָּהֶם חָבִיב מַקְדִּים אֶת שִׁבְעַת הַמִּינִים"]
COMM = "והטעם, שכל הנהנה בלא ברכה כאילו נהנה מקדשי שמים, שהעולם כולו קדש הוא עד שיתירנו בברכה"
SUB = "עיין שם בתוספות ובראשונים"
SRC = "ברכות ל״ה ע״א"
LONG = " ".join(["ונחלקו בזה הפוסקים אם החביב היינו החביב עליו עתה או החשוב בעצם, ולדעת רוב הראשונים הולכים אחר חביבות השעה"] * 14)

HEB = "אבגדהוזחטיכלמנסעפצקרשת"

def latex(n):
    o = [r"""\documentclass[a5paper,11pt]{article}
\usepackage[margin=18mm]{geometry}
\usepackage{fontspec}
\usepackage{polyglossia}
\setmainlanguage{hebrew}\setotherlanguage{english}
\newfontfamily\hebrewfont[Script=Hebrew,Path=%(F)s,BoldFont=FrankRuhlHofshi-Bold.otf]{FrankRuhlHofshi-Regular.otf}
\setmainfont[Path=%(F)s,BoldFont=FrankRuhlHofshi-Bold.otf]{FrankRuhlHofshi-Regular.otf}
\newfontfamily\englishfont{Libertinus Serif}
\usepackage[series={A,B,C},noend,noeledsec]{reledmac}
\usepackage{reledpar}
%% series A: commentary (Hebrew letters), B: sub-notes (symbols), C: sources (digits)
\makeatletter
\renewcommand\thefootnoteA{\hebrewnumeral{\value{footnoteA}}}
\renewcommand\thefootnoteB{\fnsymbol{footnoteB}}
\renewcommand\thefootnoteC{\arabic{footnoteC}}
\makeatother
\arrangementX[B]{paragraph}
\begin{document}
""" % {"F": FONTS}]
    for i in range(1, n + 1):
        o.append(r"\section*{סימן %s}" % (HEB[(i - 1) % 22]))
        for j, m in enumerate(MAIN):
            # test 4: a note inside a note. TeX drops an \insert made inside
            # another insert's material, so the emitter hoists: the mark stays
            # where it was written, the text follows the outer note.
            a = COMM + (r"\footnoteBmark" if j % 2 == 0 else "")
            hoisted = (r"\footnoteBtext{" + SUB + r"\footnoteCmark}\footnoteCtext{" + SRC + "}") if j % 2 == 0 else ""
            if j == 3 and i % 3 == 0:
                a += " " + LONG  # test 3: a long note that must run on
            o.append(m + r"\footnoteA{" + a + "}" + hoisted + r"\footnoteC{" + SRC + "}" + ("," if j % 2 == 0 else "."))
            if j % 2:
                o.append("\n")
        o.append(r"\setcounter{footnoteB}{0}")  # symbols run out at 9
    # test 5: reledpar, Hebrew original beside an English translation
    o.append(r"""
\section*{מקור ותרגום}
\begin{pairs}
\begin{Leftside}\selectlanguage{hebrew}\beginnumbering
\pstart %s \pend
\pstart %s \pend
\endnumbering\end{Leftside}
\begin{Rightside}\selectlanguage{english}\beginnumbering
\pstart It is forbidden for a person to benefit from this world without a blessing. \pend
\pstart And from here they learned that one must bless right before the benefit. \pend
\endnumbering\end{Rightside}
\end{pairs}
\Columns
\end{document}
""" % (MAIN[0] + ", " + MAIN[1] + ".", MAIN[2] + ", " + MAIN[3] + "."))
    return "\n".join(o)

def context(n):
    o = [r"""\setuppapersize[A5]
\setuplayout[backspace=18mm,width=middle,topspace=12mm,height=middle,header=0pt,footer=8mm]
\definefontfamily[ksav][rm][Frank Ruhl Hofshi]
\setupbodyfont[ksav,11pt]
\mainlanguage[he]
\setupdirections[bidi=global,method=three]
\setupalign[r2l]
\definenote[A]
\definenote[B]
\definenote[C]
\setupnotation[A][numberconversion=hebrewnumerals]
\setupnotation[B][numberconversion=set 2]
\setupnote[B][paragraph=yes]
\setupnotation[C][numberconversion=numbers]
\defineparagraphs[pair][n=2]
\starttext
"""]
    for i in range(1, n + 1):
        o.append(r"\subject{סימן %s}" % (HEB[(i - 1) % 22]))
        for j, m in enumerate(MAIN):
            k = "%d-%d" % (i, j)
            a = COMM + (r"\note[b%s]" % k if j % 2 == 0 else "")
            hoisted = (r"\setnotetext[B][b%s]{%s\note[c%s]}\setnotetext[C][c%s]{%s}" % (k, SUB, k, k, SRC)) if j % 2 == 0 else ""
            if j == 3 and i % 3 == 0:
                a += " " + LONG
            o.append(m + r"\A{" + a + "}" + hoisted + r"\C{" + SRC + "}" + ("," if j % 2 == 0 else "."))
            if j % 2:
                o.append("\n")
    o.append(r"""
\subject{מקור ותרגום}
\startpair
%s
\pair
\lefttoright It is forbidden for a person to benefit from this world without a blessing.
\stoppair
\stoptext
""" % (MAIN[0] + ", " + MAIN[1] + "."))
    return "\n".join(o)

if __name__ == "__main__":
    kind, n = sys.argv[1], int(sys.argv[2])
    print(latex(n) if kind == "latex" else context(n))
