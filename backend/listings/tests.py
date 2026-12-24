from datetime import timedelta
import secrets
from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APITestCase
from accounts.models import ResidentialComplex, User
from .models import Activity, Category, Interest, Listing


class ListingAPITests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user('owner@example.com', 'Owner-pass-7241!', first_name='Sam',
                                            last_name='Brown', phone='+77000000000', address='Private street')
        cls.neighbor = User.objects.create_user('neighbor@example.com', 'Neighbor-pass-7341!',
                                               phone='+77000000001')
        cls.third = User.objects.create_user('third@example.com', 'Third-pass-8931!',
                                            phone='+77000000002')
        cls.complex = ResidentialComplex(name='Shared Complex')
        cls.complex.set_code(secrets.token_urlsafe(16))
        cls.complex.save()
        for user in (cls.owner, cls.neighbor, cls.third):
            user.residential_complex = cls.complex
            user.residential_verified_at = timezone.now()
            user.save(update_fields=['residential_complex', 'residential_verified_at'])
        cls.tools = Category.objects.get(slug='tools')
        cls.garden = Category.objects.get(slug='garden')
        cls.offer = Listing.objects.create(owner=cls.owner, type='offer', title='Small hammer',
            description='Useful for hanging shelves', category=cls.tools, duration='2 hours',
            contact_phone='+77001234567', latitude=43.25, longitude=76.95)

    def setUp(self):
        cache.clear()
        self.authenticate()

    def payload(self, **extra):
        return {'title': 'Garden hose', 'description': 'For watering the plants', 'type': 'request',
                'category': self.garden.pk, 'duration': 'Today, 2 hours', **extra}

    def authenticate(self, user=None):
        self.client.force_authenticate(user=user or self.owner)

    def test_feed_hides_profile_and_contacts(self):
        response = self.client.get('/api/v1/listings')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['count'], 1)
        item = response.data['results'][0]
        self.assertEqual(item['owner'], {'id': self.owner.pk, 'display_name': 'Sam B.'})
        self.assertNotIn('contact_phone', item)
        self.assertNotIn('latitude', item)
        self.assertNotIn('email', item['owner'])
        self.assertNotIn('address', item['owner'])
        self.assertIsNone(item['distance_km'])

    def test_create_requires_authentication(self):
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.post('/api/v1/listings', self.payload()).status_code, 401)
        self.assertEqual(Listing.objects.count(), 1)

    def test_create_sets_owner_and_records_activity(self):
        self.authenticate(self.neighbor)
        response = self.client.post('/api/v1/listings', self.payload(owner=self.owner.pk))
        self.assertEqual(response.status_code, 201, response.data)
        listing = Listing.objects.get(pk=response.data['id'])
        self.assertEqual(listing.owner, self.neighbor)
        self.assertTrue(response.data['mine'])
        self.assertTrue(Activity.objects.filter(recipient=self.neighbor, listing=listing, type='request_created').exists())

    def test_other_user_cannot_edit_or_delete(self):
        self.authenticate(self.neighbor)
        url = f'/api/v1/listings/{self.offer.pk}'
        self.assertEqual(self.client.patch(url, {'title': 'Hacked'}).status_code, 403)
        self.assertEqual(self.client.delete(url).status_code, 403)
        self.offer.refresh_from_db()
        self.assertEqual(self.offer.title, 'Small hammer')

    def test_owner_can_update_and_delete(self):
        self.authenticate()
        url = f'/api/v1/listings/{self.offer.pk}'
        self.assertEqual(self.client.patch(url, {'available': False}, format='json').status_code, 200)
        self.assertEqual(self.client.delete(url).status_code, 204)
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(Activity.objects.filter(type='listing_deleted', listing=None).count(), 1)

    def test_filters_search_and_mine(self):
        self.authenticate(self.neighbor)
        self.client.post('/api/v1/listings', self.payload())
        response = self.client.get('/api/v1/listings', {'type': 'request', 'category': self.garden.pk, 'search': 'HOSE', 'mine': 'true'})
        self.assertEqual(response.data['count'], 1)
        self.assertEqual(response.data['results'][0]['title'], 'Garden hose')
        self.assertEqual(self.client.get('/api/v1/listings', {'type': 'offer', 'mine': 'true'}).data['count'], 0)
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get('/api/v1/listings', {'mine': 'true'}).status_code, 401)

    def test_distance_filter_and_missing_location(self):
        Listing.objects.create(owner=self.neighbor, type='offer', title='Far hammer', description='Far away',
                               category=self.tools, duration='1 day', latitude=44.25, longitude=76.95)
        Listing.objects.create(owner=self.neighbor, type='offer', title='Unknown location', description='No coordinates',
                               category=self.tools, duration='1 day')
        response = self.client.get('/api/v1/listings', {'latitude': 43.25, 'longitude': 76.95,
                                                      'radius_km': 2, 'ordering': 'nearest'})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['count'], 1)
        self.assertLess(response.data['results'][0]['distance_km'], 0.01)
        response = self.client.get('/api/v1/listings', {'latitude': 43.25, 'longitude': 76.95, 'ordering': 'nearest'})
        self.assertEqual(response.data['results'][-1]['title'], 'Unknown location')
        self.assertIsNone(response.data['results'][-1]['distance_km'])

    def test_invalid_query_parameters_return_400(self):
        for query in ({'type': 'other'}, {'category': 'x'}, {'latitude': 95, 'longitude': 0},
                      {'radius_km': 1}, {'ordering': 'nearest'}, {'latitude': 'nan', 'longitude': 0},
                      {'latitude': 0, 'longitude': 0, 'radius_km': 'inf'}):
            with self.subTest(query=query):
                self.assertEqual(self.client.get('/api/v1/listings', query).status_code, 400)

    def test_invalid_listing_data(self):
        self.authenticate()
        for fields in ({'title': '  '}, {'category': 99999}, {'type': 'other'},
                       {'latitude': 43}, {'latitude': 91, 'longitude': 70},
                       {'needed_until': str(timezone.localdate() - timedelta(days=1))},
                       {'image_url': 'ftp://example.com/photo.png'}, {'contact_social': 'javascript:alert(1)'}):
            with self.subTest(fields=fields):
                self.assertEqual(self.client.post('/api/v1/listings', self.payload(**fields), format='json').status_code, 400)
        self.assertEqual(self.client.patch(f'/api/v1/listings/{self.offer.pk}', {'type': 'request'}).status_code, 400)

    def test_request_has_no_condition(self):
        response = self.client.post('/api/v1/listings', self.payload(), format='json')
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['condition'], '')
        self.assertEqual(Listing.objects.get(pk=response.data['id']).condition, '')
        # Older clients may still send a condition; it is not stored for a request.
        response = self.client.post('/api/v1/listings', self.payload(condition='like_new'), format='json')
        self.assertEqual(response.status_code, 201, response.data)
        listing = Listing.objects.get(pk=response.data['id'])
        self.assertEqual(listing.condition, '')
        response = self.client.patch(f'/api/v1/listings/{listing.pk}', {'title': 'Long garden hose'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['condition'], '')

    def test_legacy_request_condition_is_kept_but_not_exposed(self):
        legacy = Listing.objects.create(owner=self.owner, type='request', title='Old request', description='Legacy',
                                        category=self.tools, duration='1 day', condition='good')
        self.assertEqual(self.client.get(f'/api/v1/listings/{legacy.pk}').data['condition'], '')
        legacy.refresh_from_db()
        self.assertEqual((legacy.type, legacy.condition), ('request', 'good'))

    def test_offer_requires_condition(self):
        offer = self.payload(type='offer', title='Ladder', category=self.tools.pk)
        for fields in ({}, {'condition': ''}, {'condition': 'broken'}):
            with self.subTest(fields=fields):
                response = self.client.post('/api/v1/listings', offer | fields, format='json')
                self.assertEqual(response.status_code, 400)
                self.assertIn('condition', response.data)
        response = self.client.post('/api/v1/listings', offer | {'condition': 'like_new'}, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['condition'], 'like_new')
        url = f"/api/v1/listings/{response.data['id']}"
        self.assertEqual(self.client.patch(url, {'condition': ''}, format='json').status_code, 400)
        self.assertEqual(self.client.patch(url, {'available': False}, format='json').status_code, 200)
        self.assertEqual(Listing.objects.get(pk=response.data['id']).condition, 'like_new')

    def test_contacts_require_login_and_no_private_profile_fallback(self):
        url = f'/api/v1/listings/{self.offer.pk}/contacts'
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get(url).status_code, 401)
        self.authenticate(self.neighbor)
        self.offer.contact_phone = '+79990000000'
        self.offer.save()
        self.assertEqual(self.client.get(url).data['phone'], '+77000000000')
        self.owner.phone = '+77005550000'
        self.owner.save()
        self.assertEqual(self.client.get(url).data['phone'], '+77005550000')

    def test_create_requires_phone_in_profile(self):
        self.neighbor.phone = ''
        self.neighbor.save()
        self.authenticate(self.neighbor)
        before = Listing.objects.count()
        response = self.client.post('/api/v1/listings', self.payload())
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['detail'],
                         'Add your phone number in your profile before publishing a listing.')
        self.assertEqual(Listing.objects.count(), before)

    def test_matches_exclude_wrong_type_category_owner_unavailable_and_expired(self):
        request = Listing.objects.create(owner=self.neighbor, type='request', title='Need hammer',
            description='For shelves', category=self.tools, duration='2 hours')
        common = {'title': 'Hammer', 'description': 'Matching', 'category': self.tools, 'duration': 'Today',
                  'owner': self.third, 'type': 'offer'}
        for fields in ({'type': 'request'}, {'category': self.garden}, {'owner': self.neighbor},
                       {'available': False}, {'needed_until': timezone.localdate() - timedelta(days=1)}):
            Listing.objects.create(**(common | fields))
        less_relevant = Listing.objects.create(**(common | {'title': 'Screwdriver'}))
        response = self.client.get(f'/api/v1/listings/{request.pk}/matches')
        self.assertEqual(response.status_code, 200)
        self.assertEqual([x['id'] for x in response.data['results']], [self.offer.pk, less_relevant.pk])
        request.available = False
        request.save()
        self.assertEqual(self.client.get(f'/api/v1/listings/{request.pk}/matches').data['count'], 0)

    def test_both_listing_types_require_a_profile_phone_before_responding(self):
        wanted = Listing.objects.create(owner=self.owner, type='request', title='Drill',
            description='To put up a shelf', category=self.tools, duration='1 day')
        self.neighbor.phone = ''
        self.neighbor.save(update_fields=['phone'])
        self.authenticate(self.neighbor)
        for listing in (self.offer, wanted):
            with self.subTest(kind=listing.type):
                url = f'/api/v1/listings/{listing.pk}/interest'
                response = self.client.post(url, {'phone': '+77001234567'}, format='json')
                self.assertEqual(response.status_code, 400)
                self.assertIn('phone number', str(response.data['detail']))
                self.assertFalse(Interest.objects.filter(listing=listing).exists())
                self.assertFalse(Activity.objects.filter(listing=listing).exists())
        self.assertEqual(self.client.patch('/api/v1/auth/me', {'phone': '+77001234567'},
                                           format='json').status_code, 200)
        for listing in (self.offer, wanted):
            self.assertEqual(self.client.post(f'/api/v1/listings/{listing.pk}/interest').status_code, 201)

    def test_interest_is_idempotent_and_activity_is_private(self):
        url = f'/api/v1/listings/{self.offer.pk}/interest'
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.post(url).status_code, 401)
        self.authenticate(self.neighbor)
        self.assertEqual(self.client.post(url).status_code, 201)
        self.assertEqual(self.client.post(url).status_code, 200)
        self.assertEqual(Interest.objects.count(), 1)
        self.assertEqual(Activity.objects.count(), 2)
        self.assertEqual(self.client.get('/api/v1/activity').data['count'], 1)
        self.authenticate(self.third)
        self.assertEqual(self.client.get('/api/v1/activity').data['count'], 0)
        self.authenticate()
        response = self.client.get('/api/v1/activity')
        self.assertEqual(response.data['count'], 1)
        self.assertEqual(response.data['results'][0]['actor']['id'], self.neighbor.pk)

    def test_cannot_respond_to_own_or_unavailable_listing(self):
        url = f'/api/v1/listings/{self.offer.pk}/interest'
        self.authenticate()
        self.assertEqual(self.client.post(url).status_code, 400)
        self.authenticate(self.neighbor)
        self.offer.available = False
        self.offer.save()
        self.assertEqual(self.client.post(url).status_code, 400)
        self.offer.available = True
        self.offer.needed_until = timezone.localdate() - timedelta(days=1)
        self.offer.save()
        self.assertEqual(self.client.post(url).status_code, 400)

    def test_seeded_categories_are_public_but_read_only(self):
        response = self.client.get('/api/v1/categories')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), 6)
        self.assertEqual(self.client.post('/api/v1/categories', {'name': 'Unapproved'}).status_code, 405)

    def test_pagination_and_inactive_owner(self):
        response = self.client.get('/api/v1/listings', {'page_size': 1})
        self.assertEqual(len(response.data['results']), 1)
        self.owner.is_active = False
        self.owner.save()
        self.assertEqual(self.client.get('/api/v1/listings').data['count'], 0)
        self.assertEqual(self.client.get(f'/api/v1/listings/{self.offer.pk}').status_code, 404)

    def test_cors_allows_only_configured_origin(self):
        response = self.client.options('/api/v1/listings', HTTP_ORIGIN='http://localhost:3000',
                                      HTTP_ACCESS_CONTROL_REQUEST_METHOD='POST',
                                      HTTP_ACCESS_CONTROL_REQUEST_HEADERS='authorization,content-type')
        self.assertEqual(response.headers['Access-Control-Allow-Origin'], 'http://localhost:3000')
        blocked = self.client.options('/api/v1/listings', HTTP_ORIGIN='https://unapproved.example',
                                     HTTP_ACCESS_CONTROL_REQUEST_METHOD='POST')
        self.assertNotIn('Access-Control-Allow-Origin', blocked.headers)

    def test_response_status_survives_new_requests_and_is_user_specific(self):
        self.authenticate(self.neighbor)
        self.client.post(f'/api/v1/listings/{self.offer.pk}/interest')
        self.assertTrue(self.client.get(f'/api/v1/listings/{self.offer.pk}').data['has_responded'])
        self.assertTrue(self.client.get('/api/v1/listings').data['results'][0]['has_responded'])
        self.authenticate(self.third)
        self.assertFalse(self.client.get(f'/api/v1/listings/{self.offer.pk}').data['has_responded'])
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get(f'/api/v1/listings/{self.offer.pk}').status_code, 401)

    def test_available_filter_excludes_expired_listings(self):
        self.offer.needed_until = timezone.localdate() - timedelta(days=1)
        self.offer.save()
        self.assertEqual(self.client.get('/api/v1/listings', {'available': 'true'}).data['count'], 0)
        self.assertEqual(self.client.get('/api/v1/listings', {'available': 'false'}).data['count'], 1)


class ResidentialComplexIsolationTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.complex_a = ResidentialComplex(name='Complex A')
        cls.complex_a.set_code(secrets.token_urlsafe(16))
        cls.complex_a.save()
        cls.complex_b = ResidentialComplex(name='Complex B')
        cls.complex_b.set_code(secrets.token_urlsafe(16))
        cls.complex_b.save()
        cls.owner_a = User.objects.create_user('a@example.com', 'Owner-A-pass-7241!', phone='+77001234567',
            residential_complex=cls.complex_a, residential_verified_at=timezone.now())
        cls.neighbor_a = User.objects.create_user('neighbor-a@example.com', 'Neighbor-A-pass-7341!', phone='+77000000003',
            residential_complex=cls.complex_a, residential_verified_at=timezone.now())
        cls.owner_b = User.objects.create_user('b@example.com', 'Owner-B-pass-7441!', phone='+77007654321',
            residential_complex=cls.complex_b, residential_verified_at=timezone.now())
        cls.unverified = User.objects.create_user('unverified@example.com', 'Unverified-pass-7541!')
        cls.tools = Category.objects.get(slug='tools')
        cls.offer_a = Listing.objects.create(owner=cls.owner_a, type='offer', title='A ladder',
            description='From A', category=cls.tools, duration='1 day', contact_phone='+77001234567')
        cls.offer_b = Listing.objects.create(owner=cls.owner_b, type='offer', title='B ladder',
            description='From B', category=cls.tools, duration='1 day', contact_phone='+77007654321')
        cls.legacy = Listing.objects.create(owner=cls.unverified, type='offer', title='Old listing',
            description='Preserved but hidden', category=cls.tools, duration='1 day')

    def setUp(self):
        cache.clear()

    def test_unverified_user_can_use_profile_but_not_listing_endpoints(self):
        self.client.force_authenticate(user=self.unverified)
        self.assertEqual(self.client.get('/api/v1/auth/me').status_code, 200)
        self.assertEqual(self.client.get('/api/v1/auth/residential-complexes').status_code, 200)
        listing = f'/api/v1/listings/{self.offer_a.pk}'
        for method, url, payload in (
            ('get', '/api/v1/listings', None), ('post', '/api/v1/listings', {'title': 'Blocked'}),
            ('get', listing, None), ('patch', listing, {'title': 'Blocked'}),
            ('delete', listing, None), ('get', listing + '/matches', None),
            ('get', listing + '/contacts', None), ('post', listing + '/interest', None),
            ('get', '/api/v1/activity', None)):
            with self.subTest(method=method, url=url):
                response = getattr(self.client, method)(url, payload) if payload is not None else getattr(self.client, method)(url)
                self.assertEqual(response.status_code, 403)

    def test_same_complex_can_publish_respond_and_see_contacts(self):
        self.client.force_authenticate(user=self.neighbor_a)
        response = self.client.post('/api/v1/listings', {'type': 'request', 'title': 'Need a ladder',
            'description': 'For painting', 'category': self.tools.pk, 'duration': 'Today'}, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(self.client.get('/api/v1/listings').data['count'], 2)
        self.assertEqual(self.client.post(f'/api/v1/listings/{self.offer_a.pk}/interest').status_code, 201)
        self.assertEqual(self.client.get(f'/api/v1/listings/{self.offer_a.pk}/contacts').data['phone'], '+77001234567')
        self.assertEqual(Interest.objects.filter(listing=self.offer_a, user=self.neighbor_a).count(), 1)
        self.client.force_authenticate(user=self.owner_b)
        self.assertEqual(self.client.get('/api/v1/listings').data['count'], 1)

    def test_other_complex_is_invisible_even_by_direct_id(self):
        self.client.force_authenticate(user=self.neighbor_a)
        feed = self.client.get('/api/v1/listings', {'search': 'ladder'})
        self.assertEqual(feed.status_code, 200)
        self.assertEqual([x['id'] for x in feed.data['results']], [self.offer_a.pk])
        other = f'/api/v1/listings/{self.offer_b.pk}'
        for method, url, payload in (
            ('get', other, None), ('patch', other, {'title': 'Changed'}),
            ('delete', other, None), ('get', other + '/matches', None),
            ('get', other + '/contacts', None), ('post', other + '/interest', None)):
            with self.subTest(method=method, url=url):
                response = getattr(self.client, method)(url, payload) if payload is not None else getattr(self.client, method)(url)
                self.assertEqual(response.status_code, 404)
        self.assertFalse(Interest.objects.filter(listing=self.offer_b).exists())

    def test_activity_from_another_complex_stays_hidden(self):
        Activity.objects.create(recipient=self.neighbor_a, actor=self.owner_b,
            listing=self.offer_b, residential_complex=self.complex_b,
            type='offer_requested', item_title=self.offer_b.title, description='From another complex')
        self.client.force_authenticate(user=self.neighbor_a)
        self.assertEqual(self.client.get('/api/v1/activity').data['count'], 0)

    def test_legacy_listing_becomes_visible_only_after_owner_verifies(self):
        self.client.force_authenticate(user=self.owner_a)
        self.assertEqual(self.client.get(f'/api/v1/listings/{self.legacy.pk}').status_code, 404)
        self.unverified.residential_complex = self.complex_a
        self.unverified.residential_verified_at = timezone.now()
        self.unverified.save(update_fields=['residential_complex', 'residential_verified_at'])
        self.assertEqual(self.client.get(f'/api/v1/listings/{self.legacy.pk}').status_code, 200)
