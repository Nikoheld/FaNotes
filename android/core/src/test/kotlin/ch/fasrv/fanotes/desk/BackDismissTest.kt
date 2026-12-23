package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class BackDismissTest {
    @Test
    fun backClosesEveryFullScreenDestinationNotJustTheEscapeOnes() {
        for (id in listOf("search", "tasks", "calendar", "overview")) {
            assertEquals(id, backDismisses(BackLayer(EscapeLayer(destination = id))))
        }
        for (id in listOf("cards", "books", "study", "history", "conflicts")) {
            assertNull(escapeDismisses(EscapeLayer(destination = id)), "Escape skips $id")
            assertEquals("destination", backDismisses(BackLayer(EscapeLayer(destination = id))))
        }
    }

    @Test
    fun backClosesFocusTabsAndMorePanelAndThenWalksTheNoteHistory() {
        assertEquals("tabs", backDismisses(BackLayer(tabsOpen = true, canGoBack = true)))
        assertEquals("editor-menu", backDismisses(BackLayer(EscapeLayer(editorMenu = true, penCard = true), canGoBack = true)))
        assertEquals("pen-card", backDismisses(BackLayer(EscapeLayer(penCard = true, selection = true, pen = true), canGoBack = true)))
        assertEquals("tabs", backDismisses(BackLayer(EscapeLayer(editorMenu = true, penCard = true), tabsOpen = true)))
        assertEquals("focus", backDismisses(BackLayer(EscapeLayer(focus = true), canGoBack = true)))
        assertEquals("history-back", backDismisses(BackLayer(canGoBack = true)))
        assertNull(backDismisses(BackLayer()), "a bare note editor lets the system leave the app")
    }

    @Test
    fun dialogsCloseBeforeDestinationsAndBackNeverSwitchesPenToKeyboard() {
        assertEquals("confirm", backDismisses(BackLayer(EscapeLayer(confirm = true, destination = "cards"), tabsOpen = true)))
        assertNull(backDismisses(BackLayer(EscapeLayer(pen = true, sheet = true))))
        assertNotNull(escapeDismisses(EscapeLayer(pen = true)))
    }

    @Test
    fun backInTheWelcomeFlowGoesToThePreviousStepAndOnlyThenLeaves() {
        val second = firstRunStep(firstRunStart(), 1)
        assertEquals(0, firstRunBack(second)?.step)
        assertNull(firstRunBack(firstRunStart()))
    }
}
