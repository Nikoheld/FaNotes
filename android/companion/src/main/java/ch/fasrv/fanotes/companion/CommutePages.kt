package ch.fasrv.fanotes.companion

import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import ch.fasrv.fanotes.commute.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.launch

/** The three Pendelstrecken pages: route list, editor and route detail. */
@Composable
fun CommuteScreen(model: CompanionModel, page: Page) {
    when (page) {
        Page.CommuteEdit -> CommuteEditPage(model)
        Page.CommuteDetail -> CommuteDetailPage(model)
        Page.CommuteTrip -> CommuteTripPage(model)
        else -> CommuteListPage(model)
    }
}

/**
 * Refreshes the boards every 60 s, but only while the screen is on top (resumed) and a trip leaves within
 * 30 minutes. Otherwise no timer exists at all.
 */
@Composable
fun CommuteRefreshTimer(model: CompanionModel, board: RouteBoard?, nowMs: Long) {
    val owner = LocalLifecycleOwner.current
    val due = departsWithin(board, nowMs)
    LaunchedEffect(due, owner) {
        if (!due) return@LaunchedEffect
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                delay(COMMUTE_TICK_MS)
                model.refreshCommute(force = true)
            }
        }
    }
}

const val COMMUTE_TICK_MS = 60_000L

@Composable
private fun CommuteListPage(model: CompanionModel) {
    // Opening the list is a deliberate use of the feature: ask the server even for an install that never linked a school.
    PageLoadEffect { model.refreshCommute(force = true, withRoutes = true) }
    CommuteListContent(
        ui = model.commute,
        onOpen = { model.editCommuteRoute(it.id) },
        onMove = { route, delta -> model.moveCommuteRoute(route.id, delta) },
        onAdd = { model.editCommuteRoute(null) },
        onThreshold = model::setCommuteThreshold,
        onNotifications = { model.navigate(Page.Notifications) },
    )
}

/** Asked over the route editor; in the first-run screens from inside its dialog, so that nothing lies over the question. */
@Composable
internal fun RouteQuestion(model: CompanionModel) {
    if (model.commuteLeave != null && !model.commuteSaving) DiscardDialog(t(R.string.discard_route_title), model::keepRoute, t(R.string.discard_route_body), model::discardRoute)
}

@Composable
private fun CommuteEditPage(model: CompanionModel) {
    val draft = model.commuteDraft
    if (draft == null) {
        // Nothing to edit (the draft was saved or dropped): leave, except inside the onboarding dialog, which closes itself.
        if (!model.onboardingCommute) PageLoadEffect { if (model.route.page == Page.CommuteEdit) model.back() }
        return
    }
    CommuteEditor(
        route = draft, isNew = model.commuteDraftNew, defaultThreshold = model.commute.settings.delayThreshold, saving = model.commuteSaving,
        searchStops = { model.graph.commute.searchStops(it) },
        loadConnections = { route, at -> model.graph.commute.connections(route, at) },
        openPicker = model.commuteOpenPicker,
        onPickerHandled = { model.commuteOpenPicker = false },
        onChange = { model.commuteDraft = it },
        onSave = model::saveCommuteDraft,
        onDelete = if (model.commuteDraftNew) null else ({ model.deleteCommuteRoute(draft.id) }),
    )
}

@Composable
private fun CommuteDetailPage(model: CompanionModel) {
    val ui = model.commute
    val route = ui.routes.firstOrNull { it.id == model.commuteDetailId }
    if (route == null) {
        // Unknown or deleted route (an old notice): the list is the place to look.
        LaunchedEffect(ui.loaded) { if (ui.loaded) model.back() }
        return
    }
    val now = rememberNow().toEpochMilli()
    val board = ui.board(route.id)
    var extra by remember(route.id) { mutableStateOf(emptyList<Trip>()) }
    var loading by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var othersOpen by rememberSaveable(route.id) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    fun more(earlier: Boolean) {
        val shown = (board?.trips.orEmpty() + extra)
        val anchor = if (earlier) shown.minByOrNull { isoMillis(it.plannedDeparture) ?: Long.MAX_VALUE }?.plannedArrival
            else shown.maxByOrNull { isoMillis(it.plannedDeparture) ?: 0L }?.plannedDeparture
        val at = anchor?.takeIf { it.isNotBlank() } ?: board?.target?.at ?: return
        loading = true; failed = false
        scope.launch {
            try {
                // Earlier: trips that arrive before the earliest shown one does. Later: trips leaving after the last.
                val found = model.graph.commute.trips(route.id, at, arrive = earlier)
                extra = (extra + found).distinctBy { it.id }
            } catch (error: CancellationException) { throw error } catch (_: Exception) { failed = true }
            loading = false
        }
    }
    CommuteRefreshTimer(model, board, now)
    CompositionLocalProvider(LocalOpenCommuteTrip provides { trip -> model.openCommuteTrip(route.id, trip) }) {
    RefreshableScreenList(model.commute.refreshing, { model.refreshCommute(force = true, withRoutes = true) }) {
        commuteDetailItems(route, board, extra, ui.provider, now, loading, failed, { more(true) }, { more(false) }, { model.editCommuteRoute(route.id) },
            othersOpen, { othersOpen = !othersOpen }, { model.editCommuteRoute(route.id, openPicker = true) })
    }
    }
}

/**
 * The connection detail of one trip. It asks our server for every stop and the vehicle position right away and then every
 * 30 s, but only while the screen is on top ([Lifecycle.State.STARTED]); pull-to-refresh asks at once. The first paint
 * uses the trip as the board knows it, so the screen does not jump when the stops arrive.
 */
@Composable
fun CommuteTripPage(model: CompanionModel) {
    val ref = model.commuteTrip
    val ui = model.commute
    if (ref.tripId.isBlank()) {
        PageLoadEffect { model.back() }
        return
    }
    val route = ui.routes.firstOrNull { it.id == ref.routeId }
    val seed = remember(ui.boards, ref) { ui.board(ref.routeId)?.findTrip(ref.tripId) }
    // A trip of the way back (both ways from now) is asked for there first.
    val back by rememberUpdatedState(ui.board(ref.routeId)?.isBackTrip(ref.tripId) == true)
    var state by remember(ref) { mutableStateOf(TripDetailUi()) }
    val signal = remember(ref) { Channel<Unit>(Channel.CONFLATED) }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(ref, owner) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                state = state.copy(refreshing = true)
                state = try {
                    val detail = model.graph.commute.tripDetail(ref.routeId, ref.tripId, ref.plannedDeparture, back)
                    state.copy(detail = detail, failed = false, refreshing = false)
                } catch (error: CancellationException) { throw error } catch (_: Exception) { state.copy(failed = true, refreshing = false) }
                withTimeoutOrNull(TRIP_DETAIL_TICK_MS) { signal.receive() }
            }
        }
    }
    CommuteTripDetailContent(
        ui = state.copy(seed = seed), routeName = route?.let(::routeTitle).orEmpty(),
        onRefresh = { signal.trySend(Unit) }, onRetry = { signal.trySend(Unit) }, onOpenRoute = { model.showCommuteRoute(ref.routeId) },
    )
}

const val TRIP_DETAIL_TICK_MS = 30_000L
