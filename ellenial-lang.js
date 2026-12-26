/*! ellenial-lang.js · shared Ellenial pattern · AGPL-3.0 · no dependencies, no tracking
 *
 * Swedish and English for an app that is written in English. The Swedish words live in sv.js,
 * one line per text: 'English text': 'Svensk text'.
 *
 * HOW IT WORKS
 * - tx('Show all {n} dishes', { n: 8 }) gives the text in the chosen language, with {n} filled in.
 *   A text missing from sv.js shows in English, so the app never breaks. Tests list missing texts.
 * - 'you#by' is the same English word with another Swedish form. Everything after # is never shown.
 * - EllenialLang.page() translates the words written straight in index.html. Call it once, first in app.js.
 * - Auto follows the phone: Swedish (and Norwegian or Danish) phones get Swedish, all others English.
 * - Picking a language saves it on this phone only and reloads the page.
 * - Test with ?lang=sv or ?lang=en (not saved).
 *
 * Load sv.js and then this file in <head>, without defer, so the page never flashes in the other language.
 */
;(function () {
  'use strict'
  var KEY = 'ellenial-lang'
  var SV = window.ELLENIAL_SV || {}

  function saved() {
    try { var v = localStorage.getItem(KEY); return v === 'sv' || v === 'en' ? v : null } catch (e) { return null }
  }
  function fromPhone() {
    var n = (navigator.languages && navigator.languages[0]) || navigator.language || 'en'
    return /^(sv|nb|nn|no|da)\b/i.test(n) ? 'sv' : 'en'
  }
  var match = /[?&]lang=(sv|en)\b/.exec(location.search)
  var lang = match ? match[1] : saved() || fromPhone()
  var root = document.documentElement
  root.lang = lang

  function has(key) { return Object.prototype.hasOwnProperty.call(SV, key) }
  function tx(key, values) {
    var text = lang === 'sv' && has(key) ? SV[key] : key.replace(/#\w+$/, '')
    return values ? text.replace(/\{(\w+)\}/g, function (all, name) { return name in values ? values[name] : all }) : text
  }

  // Swaps the words in index.html. Names and other content that isn't in sv.js are left alone.
  function page() {
    if (lang === 'sv') {
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), node
      while ((node = walker.nextNode())) {
        var key = node.nodeValue.replace(/\s+/g, ' ').trim()
        if (key && has(key)) node.nodeValue = node.nodeValue.match(/^\s*/)[0] + SV[key] + node.nodeValue.match(/\s*$/)[0]
      }
      ;['aria-label', 'placeholder', 'title', 'content'].forEach(function (name) {
        document.querySelectorAll('[' + name + ']').forEach(function (e) {
          var value = e.getAttribute(name)
          if (has(value)) e.setAttribute(name, SV[value])
        })
      })
    }
    root.classList.remove('lang-wait')
  }

  // Swedish pages stay hidden for the moment it takes to swap the words (.lang-wait in styles.css).
  if (lang === 'sv') {
    root.classList.add('lang-wait')
    window.addEventListener('load', function () { root.classList.remove('lang-wait') }) // never leave it hidden
  }

  window.tx = tx
  window.EllenialLang = {
    lang: lang,
    page: page,
    // For the Language row in Settings: 'auto', 'sv' or 'en'.
    get: function () { return saved() || 'auto' },
    set: function (choice) {
      try { if (choice === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, choice) } catch (e) {}
      if ((choice === 'auto' ? fromPhone() : choice) === lang) return
      location.assign(location.pathname + location.hash) // drops ?lang=, so the choice counts
      if (location.search === '') location.reload()
    }
  }
})()
